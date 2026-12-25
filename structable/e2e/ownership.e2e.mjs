// The setup link (backend_rs --ownership-link): what was made before there were accounts is everyone's, until whoever
// runs the server opens it signed in. Then it is theirs alone, but for what they leave open; others go on with their own.
import { e2e, newPerson, runStamp } from './harness.mjs';

const stamp = runStamp();
const tables = { closed: `__Test_Claude_closed_${stamp}`, open: `__Test_Claude_open_${stamp}`, bobs: `__Test_Claude_bobs_${stamp}` };
const rowIn = (table) => ({ id: `${table}_row`, name: `${table} row` });
const ana = newPerson('ana');
const bob = newPerson('bob');
const LINK = process.env.E2E_SETUP_PATH;
const SOON = { tries: 60, stepMs: 250 };

const isShown = (locator) => () => locator.isVisible();
const heading = (page, name) => page.getByRole('heading', { name });
const cell = (page, table) => page.locator(`[data-key$="${rowIn(table).id}:full_name"]`).first();
const makeTable = 'await c.createTable({ id: a.table, title: a.table }); await c.createRow(a.table, a.row.id, { full_name: a.row.name });';

await e2e('taking over what nobody owns', async ({ page, check, client, cleanup, waitFor, openAddress, synced }) => {
  // Signed out: made by nobody who is known, so everyone's.
  for (const table of [tables.closed, tables.open]) await client(makeTable, { table, row: rowIn(table) });
  await synced();

  const visitor = await openAddress(LINK, { isStranger: true });
  check('signed out, the link asks to sign in', await waitFor(isShown(heading(visitor, 'Sign in to Structable')), true, SOON));
  // Signing in leaves the page and comes back to its address, which the sign-in service is told.
  check('…and keeps its code out of the address', await waitFor(async () => new URL(visitor.url()).hash, '', SOON), visitor.url().replace(/#.+/, '#…'));

  const take = (onPage) => onPage.getByRole('button', { name: 'Make them mine' }).click();
  const answer = (onPage) => onPage.getByRole('main').getByRole('alert');
  const guess = await openAddress(`/own#${'0'.repeat(64)}`, { user: bob });
  await take(guess);
  check('another code is refused', await waitFor(async () => /not the one this server made/.test(await answer(guess).textContent()), true, SOON));

  const anas = await openAddress(LINK, { user: ana });
  await waitFor(async () => new URL(anas.url()).hash, '', SOON);
  await anas.reload({ waitUntil: 'domcontentloaded' });
  const choice = (table) => anas.getByRole('checkbox', { name: table });
  check('Ana is shown what is everyone’s', await waitFor(isShown(choice(tables.closed)), true, SOON) && await choice(tables.open).isVisible());
  await choice(tables.open).check();
  await take(anas);
  const done = anas.getByRole('status').filter({ hasText: /^Done: \d+/ });
  check('…and takes it over', await waitFor(isShown(done), true, SOON), await done.textContent().catch(() => ''));
  await anas.getByRole('button', { name: 'Open my tables' }).click();
  await anas.waitForFunction(() => globalThis.__structableSyncClient?.client);
  cleanup(async () => {
    for (const table of [tables.closed, tables.open]) await client('await c.deleteRow(a.table, a.id); await c.deleteTable(a.table);', { table, id: rowIn(table).id }, anas);
    await synced(anas);
  });
  const levels = 'return (await c.fetchTables()).filter((table) => a.includes(table.id)).map((table) => `${table.my_level} ${table.public_level}`).sort().join();';
  check('…as the owner; one stays open to who has its link', (await client(levels, [tables.closed, tables.open], anas)) === 'owner edit,owner none');

  const late = await openAddress(LINK, { user: bob });
  await take(late);
  check('the link works once', await waitFor(async () => /has an owner already/.test(await answer(late).textContent()), true, SOON));

  const closed = await openAddress(`/t/${tables.closed}`, { user: bob });
  check('others find the taken table private', await waitFor(isShown(heading(closed, /This table is private/)), true, SOON));
  await page.goto(page.url().replace(/\/t\/.*/, `/t/${tables.closed}`), { waitUntil: 'domcontentloaded' });
  check('…also who made it, signed out', await waitFor(isShown(cell(page, tables.closed)), false, SOON));
  const open = await openAddress(`/t/${tables.open}`, { isStranger: true });
  check('the one left open opens for a visitor', await waitFor(isShown(cell(open, tables.open)), true, SOON));

  // ── Others go on with their own ──
  await client(makeTable, { table: tables.bobs, row: rowIn(tables.bobs) }, closed);
  cleanup(() => client('await c.deleteRow(a.table, a.id); await c.deleteTable(a.table);', { table: tables.bobs, id: rowIn(tables.bobs).id }, closed).then(() => synced(closed)));
  const boardId = `__Test_Claude_board_${stamp}`;
  await client('await c.createRow("board", a, { full_name: a, classes: ["board"] });', boardId, closed);
  cleanup(() => client('await c.deleteRow("board", a);', boardId, closed).then(() => synced(closed)));
  await synced(closed);
  const refused = await client('return c.rejected$.value.map((change) => `${change.target}: ${change.reason}`).join();', null, closed);
  const bobsLevels = await client(levels, [tables.bobs], closed);
  check('Bob still makes tables and boards of his own', refused === '' && bobsLevels === 'owner none', `${bobsLevels} ${refused}`);
  const seenByAna = await client(`
    const tables = (await c.fetchTables()).map((table) => table.id);
    const boards = (await c.fetchDataRows("board", new URLSearchParams())).data.map((row) => row.id);
    return [...tables, ...boards].filter((id) => a.includes(id));
  `, [tables.bobs, boardId], anas);
  check('…which whoever owns the app does not see', seenByAna.length === 0, seenByAna.join());
}, { needsPeople: true });
