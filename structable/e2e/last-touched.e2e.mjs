// When Last Touched (services/nodeTouches.ts): opening a node (here: zooming into it) stamps its when_last_touched on
// the server and is no edit (when_last_modified stays); the table has the column, so it can be sorted newest first.
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const name = `__Test_Claude_lt_${stamp}`;
const id = `__Test_Claude_lt${stamp}`;

await e2e('last touched', async ({ page, check, client, cleanup, waitFor }) => {
  const onServer = async () => {
    const rows = await client(`
      const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
      return read.data.filter((row) => row.id === a.id).map((row) => ({ modified: row.when_last_modified, touched: row.when_last_touched }));
    `, { t: TABLE, q: stamp, id });
    return rows[0] ?? null;
  };
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id }));

  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id, name });
  check('a new node has a When Last Touched', await waitFor(async () => Boolean((await onServer())?.touched), true, { tries: 30, stepMs: 1000 }));
  const before = await onServer();
  check('…about when it was made, as its When Last Modified', Math.abs(Date.parse(before.touched) - Date.parse(before.modified)) < 2_000,
    JSON.stringify(before));

  await page.reload();
  check('the table has the column', await waitFor(async () => (await page.locator('[data-key^="header:when_last_touched:"]').count()) > 0, true));

  await page.waitForTimeout(1_100); // a touch a clear moment after the creation
  const openedAt = Date.now();
  await page.goto(`${SITE}/t/${TABLE}/${id}`);
  await page.waitForFunction(() => globalThis.__structableSyncClient?.client); // the new page's, for reading the server
  const after = async () => onServer();
  check('zooming into the node touches it on the server',
    await waitFor(async () => Date.parse((await after())?.touched ?? '') > Date.parse(before.touched), true, { tries: 30, stepMs: 1000 }),
    JSON.stringify(await after()));
  const now = await after();
  // Each of the tests' two databases stamps its own times (ms apart) and either may answer: compare with the opening.
  check('…and is no edit (When Last Modified stays before the opening)', Date.parse(now.modified) < openedAt,
    JSON.stringify({ before, now, openedAt: new Date(openedAt).toISOString() }));
});
