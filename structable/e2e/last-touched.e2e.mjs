// When Last Touched (services/lastTouched.ts, nodeTouches.ts): a new node has the time it was made, at once on screen and
// on the server, whatever values it came with and however late it was sent. Opening a node (here: zooming into it) stamps its when_last_touched on
// the server and is no edit (when_last_modified stays); the table has the column, so it can be sorted newest first.
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const name = `__Test_Claude_lt_${stamp}`;
const id = `__Test_Claude_lt${stamp}`;

await e2e('last touched', async ({ page, check, client, cleanup, waitFor, synced }) => {
  const onServer = async () => {
    const rows = await client(`
      const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
      return read.data.filter((row) => row.id === a.id).map((row) => ({ created: row.when_created, modified: row.when_last_modified, touched: row.when_last_touched }));
    `, { t: TABLE, q: stamp, id });
    return rows[0] ?? null;
  };
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id }));

  // Made as the app makes a node: with the device's time as its When Created, a while ago (offline), and with a value.
  const madeAt = new Date(Date.now() - 3_600_000).toISOString();
  await client('await c.createRow(a.t, a.id, { full_name: a.name, when_happened: a.at, when_created: a.at });', { t: TABLE, id, name, at: madeAt });
  check('a new node has a When Last Touched', await waitFor(async () => Boolean((await onServer())?.touched), true, { tries: 30, stepMs: 1000 }));
  const before = await onServer();
  check('…equal to its When Created, though it was sent later and with a value',
    [before.created, before.modified, before.touched].every((time) => Date.parse(time) === Date.parse(madeAt)), JSON.stringify(before));

  await page.reload();
  check('the table has the column', await waitFor(async () => (await page.locator('[data-key^="header:when_last_touched:"]').count()) > 0, true));

  // Added in the app, with no answer from the server.
  const added = `${name}_added`;
  await page.context().setOffline(true);
  await page.getByRole('button', { name: /^Add node under/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add row' });
  await dialog.getByLabel('Full Name').click();
  await page.keyboard.type(added);
  await dialog.getByRole('button', { name: 'Add row' }).click();
  const nameCell = page.locator('[data-key$=":full_name"]').filter({ hasText: added }).first();
  await nameCell.waitFor();
  const addedId = (await nameCell.getAttribute('data-key')).replace(/^cell:|:full_name$/g, '');
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: addedId }));
  const timeIn = (column) => page.locator(`[data-key="cell:${addedId}:${column}"]`).first().innerText().catch(() => '');
  check('a node added here shows its When Last Touched at once', await waitFor(async () => (await timeIn('when_last_touched')) !== '', true, { tries: 8 }), await timeIn('when_last_touched'));
  check('…the same as its When Created', (await timeIn('when_last_touched')) === (await timeIn('when_created')), `${await timeIn('when_last_touched')} / ${await timeIn('when_created')}`);
  await page.context().setOffline(false);
  await synced();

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
