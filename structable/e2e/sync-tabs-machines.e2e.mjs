// Sync corner cases, end to end: two tabs of one browser (one device store), several machines (own storage each),
// offline edits meeting, a delete meeting an edit, and a send that fails half-way. A third machine reads what the
// server holds. Sending is cut or held per page (page.route on ApplyOps), as on a bad connection.
// Unit tests of the same rules: sync_core (cargo test: tabs, queue order, edit bases), sync_model conflict/text_merge.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const note = `__Test_Claude_note_${stamp}`;
const amount = `__Test_Claude_amount_${stamp}`;
const node = (key) => ({ id: `__Test_Claude_sy${key}${stamp}`, name: `__Test_Claude_sync_${key}_${stamp}` });
const rows = { tabs: node('t'), words: node('w'), numbers: node('n'), cells: node('c'), deleted: node('d'), flight: node('f'), rescanned: node('r'), third: node('h'), closed: node('l') };

const APPLY_OP = '**/structable.Sync/ApplyOps';
const SETTLE_MS = 45_000;

await e2e('sync: tabs, machines, conflicts', async ({ page, check, client, cleanup, waitFor, openPage, openTab, synced }) => {
  const edit = (onPage, rowId, columnId, value, base) => client(
    'await c.upsertCellValue(a.row, a.column, a.value, a.t, a.base ?? undefined);',
    { t: TABLE, row: rowId, column: columnId, value, base: base ?? null }, onPage,
  );
  const queued = (onPage) => onPage.evaluate(() => globalThis.__structableSyncClient.client.queueLength);
  /** Sending cut: changes stay queued on that page (and in its device store). */
  const cutSending = (onPage) => onPage.route(APPLY_OP, (route) => route.abort('internetdisconnected'));
  const restoreSending = async (onPage) => {
    await onPage.unroute(APPLY_OP);
    await onPage.evaluate(() => globalThis.__structableSyncClient.client.triggerFlush());
  };

  cleanup(() => client('for (const id of a.columns) await c.deleteCustomColumn(id);', { columns: [note, amount] }));
  await client(`
    await c.createCustomColumn(a.t, { title: a.note, types: ['text'] }, a.note);
    await c.createCustomColumn(a.t, { title: a.amount, types: ['numeric'] }, a.amount);
  `, { t: TABLE, note, amount });
  const all = Object.values(rows);
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: all.map((row) => row.id) }));
  for (const row of all) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await edit(page, rows.words.id, note, 'alpha beta gamma');
  await edit(page, rows.numbers.id, amount, 1);
  for (const row of [rows.flight, rows.rescanned, rows.third, rows.closed]) await edit(page, row.id, note, 'w0');
  await synced();

  // A third machine that only reads: what the server holds.
  const observer = await openPage();
  const onServer = (rowId) => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.find((row) => row.id === a.id) ?? null;
  `, { t: TABLE, q: stamp, id: rowId }, observer);
  const settlesTo = async (name, rowId, read, expected) => {
    const ok = await waitFor(async () => read(await onServer(rowId)), expected, { tries: SETTLE_MS / 1000, stepMs: 1000 });
    check(name, ok, ok ? '' : `server has ${JSON.stringify(await onServer(rowId))}`);
  };
  check('the reading machine finds the rows', (await onServer(rows.tabs.id)) !== null);

  // ── Two tabs, one device store: a tab's answer for its edit must not remove the other tab's later edit ──────────
  const tab = await openTab(page);
  await cutSending(page);
  await cutSending(tab);
  await edit(page, rows.tabs.id, note, 'from the first tab');
  await page.waitForTimeout(50);
  await edit(tab, rows.tabs.id, note, 'from the second tab, later');
  await restoreSending(page);
  // The second tab closes before it could send: its edit is only in the device store the tabs share.
  await tab.close();
  await settlesTo('two tabs: the later edit, made in a tab closed before sending, reaches the server', rows.tabs.id,
    (row) => row?.[note], 'from the second tab, later');
  await synced();

  // ── Two machines offline, one text changed in two places: both changes kept, no conflict ────────────────────────
  const other = await openPage();
  await cutSending(page);
  await cutSending(other);
  await edit(page, rows.words.id, note, 'alpha ONE beta gamma', 'alpha beta gamma');
  await edit(other, rows.words.id, note, 'alpha beta gamma TWO', 'alpha beta gamma');
  await restoreSending(page);
  await restoreSending(other);
  await settlesTo('two machines: both changes of one text are kept (merged word by word)', rows.words.id,
    (row) => row?.[note], 'alpha ONE beta gamma TWO');
  check('merged texts are no conflict', !(await onServer(rows.words.id))?.[`${note}__conflict`]);

  // ── Two machines offline, one number changed differently: the later shows, both are kept to choose from ────────
  await cutSending(page);
  await cutSending(other);
  await edit(page, rows.numbers.id, amount, 2, 1);
  await page.waitForTimeout(50);
  await edit(other, rows.numbers.id, amount, 3, 1);
  // The later edit reaches the server first; the earlier one arrives after it.
  await restoreSending(other);
  await synced(other);
  await restoreSending(page);
  await synced();
  await settlesTo('a conflict: the later edit shows, whatever order they arrive in', rows.numbers.id, (row) => Number(row?.[amount]), 3);
  const kept = (await onServer(rows.numbers.id))?.[`${amount}__conflict`];
  const keptValues = Array.isArray(kept) ? kept.map((item) => Number(item.value)).sort().join(',') : '';
  check('a conflict: both values are kept beside the cell, to choose from', keptValues === '2,3', JSON.stringify(kept));

  // ── Two machines offline, different cells of one node: never a conflict ──────────────────────────────────────────
  await cutSending(page);
  await cutSending(other);
  await edit(page, rows.cells.id, note, 'note from the first machine');
  await edit(other, rows.cells.id, amount, 42);
  await restoreSending(page);
  await restoreSending(other);
  await settlesTo('different cells: the first machine’s edit stays', rows.cells.id, (row) => row?.[note], 'note from the first machine');
  await settlesTo('different cells: the second machine’s edit stays', rows.cells.id, (row) => Number(row?.[amount]), 42);
  const cellsRow = await onServer(rows.cells.id);
  check('different cells: no conflict', !cellsRow?.[`${note}__conflict`] && !cellsRow?.[`${amount}__conflict`]);

  // ── A node deleted on one machine while another edits it offline: the edit is refused, kept, and said so ────────
  await synced(other);
  await cutSending(other);
  await edit(other, rows.deleted.id, note, 'edited after it was deleted elsewhere');
  await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: rows.deleted.id });
  await synced();
  await restoreSending(other);
  const refusedAbout = () => other.evaluate((rowId) => globalThis.__structableSyncClient.client.getRejectedChanges()
    .filter((change) => change.data?.row_id === rowId).length, rows.deleted.id);
  const refused = await waitFor(refusedAbout, 1, { tries: 60, stepMs: 500 });
  check('delete meets an edit: the edit is refused, and kept on that machine (not lost)', refused);
  check('delete meets an edit: the node stays deleted', (await onServer(rows.deleted.id)) === null);
  await other.evaluate(async (rowId) => {
    const c = globalThis.__structableSyncClient.client;
    for (const change of c.getRejectedChanges().filter((item) => item.data?.row_id === rowId)) await c.discardRejected(change.id);
  }, rows.deleted.id);

  // ── An edit whose sending fails half-way, edited again meanwhile: no word is lost ───────────────────────────────
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  let held = false;
  await page.route(APPLY_OP, async (route) => {
    if (held) return route.continue();
    held = true;
    await released;
    await route.abort('connectionreset');
  });
  // Not awaited: its sending is held.
  void client('c.upsertCellValue(a.row, a.column, "w0 w1", a.t, "w0");', { t: TABLE, row: rows.flight.id, column: note });
  check('the first edit is on its way (held)', await waitFor(async () => held, true));
  await edit(page, rows.flight.id, note, 'w0 w1 w2', 'w0');
  check('both edits wait while the first is on its way', (await queued(page)) === 2, `queued: ${await queued(page)}`);
  release();
  await settlesTo('a failed send edited again meanwhile: the text has every word', rows.flight.id, (row) => row?.[note], 'w0 w1 w2');
  await page.unroute(APPLY_OP);
  await synced();

  // ── Edited again after a sending failed, before the next attempt: no word is lost ───────────────────────────────
  // (the server may have the first edit or not, so it goes out again, and the second starts from it)
  const editTwiceWithoutSending = async (onPage, rowId) => {
    await cutSending(onPage);
    await edit(onPage, rowId, note, 'w0 w1', 'w0');
    await edit(onPage, rowId, note, 'w0 w1 w2', 'w0');
  };
  await editTwiceWithoutSending(page, rows.rescanned.id);
  await client("await c.inner.rescan();", {});
  await restoreSending(page);
  await settlesTo('after a failed send: the look at the device store loses no word', rows.rescanned.id, (row) => row?.[note], 'w0 w1 w2');

  await editTwiceWithoutSending(page, rows.third.id);
  await edit(page, rows.third.id, note, 'w0 w1 w2 w3', 'w0');
  await restoreSending(page);
  await settlesTo('after a failed send: a third edit loses no word', rows.third.id, (row) => row?.[note], 'w0 w1 w2 w3');

  const closing = await openTab(page);
  await editTwiceWithoutSending(closing, rows.closed.id);
  await closing.close();
  await client("await c.inner.rescan();", {});
  await settlesTo('after a failed send: closing the tab loses no word', rows.closed.id, (row) => row?.[note], 'w0 w1 w2');
  await synced();
});
