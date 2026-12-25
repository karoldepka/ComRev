// Many changes made offline go out in few requests once the network is back (sync_core/src/flush.rs), in their order;
// one the server refuses is kept and holds back none of the others.
// Unit tests: sync_core (what a request takes), sync_model/src/service/tests.rs (how the server answers).
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const ROW_COUNT = 120;
const ids = Array.from({ length: ROW_COUNT }, (_, index) => `__Test_Claude_ba${stamp}_${String(index + 1).padStart(3, '0')}`);
/** Where the change the server refuses stands: a cell of a row that is nowhere. */
const REFUSED_AFTER = 40;

await e2e('many changes at once', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  const requests = [];
  page.on('request', (request) => { if (request.url().endsWith('/structable.Sync/ApplyOps')) requests.push(request); });

  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id); for (const refused of c.getRejectedChanges()) await c.discardRejected(refused.id);', { t: TABLE, ids }));
  await page.context().setOffline(true);
  await client(`
    for (const [index, id] of a.ids.entries()) {
      await c.createRow(a.t, id, { full_name: id });
      if (index === a.refusedAfter) await c.upsertCellValue('__Test_Claude_nowhere_' + a.stamp, 'full_name', 'lost?', a.t);
    }
  `, { t: TABLE, ids, stamp, refusedAfter: REFUSED_AFTER });
  const waiting = await page.evaluate(() => globalThis.__structableSyncClient.client.queueLength);
  check('offline: every change waits', waiting >= ROW_COUNT, `${waiting} changes`);

  requests.length = 0;
  const backAt = performance.now();
  await page.context().setOffline(false);
  await synced();
  check('back online: they go out together, not one by one', requests.length <= 15, `${requests.length} requests, ${Math.round(performance.now() - backAt)} ms`);
  const refused = await client('return c.getRejectedChanges().length;');
  check('the one the server refuses is kept, to be dealt with', refused === 1, `${refused} refused`);

  const other = await openPage();
  const onServer = () => client('return (await c.fetchDataRows(a.t, new URLSearchParams({ q: a.stamp, per_page: "200", sort: "when_created:asc" }))).data.map((row) => row.id).join();', { t: TABLE, stamp }, other);
  check('another device has all of them', await waitFor(async () => (await onServer()).split(',').sort().join(), ids.join()), `${(await onServer()).split(',').length} rows`);
  const order = await onServer();
  const moved = order.split(',').findIndex((id, index) => id !== ids[index]);
  check('…in the order they were made in', order === ids.join(), moved < 0 ? '' : `place ${moved + 1}: ${order.split(',').slice(moved, moved + 3).map((id) => id.slice(-3))}`);
});
