// Sharing a table, as each of the people sees it: private at first; open to anyone with the link for viewing (without
// the sign-in screen, live, nothing to change); closed again (it goes from the open page); shared with one person, who
// may edit, then only view, then nothing. Server rules: sync_model/src/permissions; what is read: backend_rs/src/reading.
import { e2e, newPerson, runStamp } from './harness.mjs';

const stamp = runStamp();
const table = `__Test_Claude_shared_${stamp}`;
const rows = ['a', 'b'].map((letter) => ({ id: `__Test_Claude_sh${letter}${stamp}`, name: `__Test_Claude_sh_${letter}_${stamp}` }));
const ana = newPerson('ana');
const bob = newPerson('bob');
const SOON = { tries: 60, stepMs: 250 };

const cell = (page, row) => page.locator(`[data-key$="${row.id}:full_name"]`).first();
const isShown = (locator) => () => locator.isVisible();
/** Whether the cell says `text` (next to the badges of its classes). */
const says = (page, row, text) => async () => (await cell(page, row).innerText()).includes(text);
const tablesOf = (client, page) => client('return (await c.fetchTables()).map((each) => each.id);', null, page);
const closed = (page) => page.getByRole('heading', { name: 'This table is private, or the link is wrong' });
const closedMeanwhile = (page) => page.getByRole('heading', { name: 'This table is no longer open to you' });
const viewOnly = (page) => page.locator('.table-toolbar .access-limited');
const signInScreen = (page) => page.locator('.sign-in-screen');

/** Opens the Share dialog of the table, does `work` in it, and closes it. */
async function inShareDialog(page, work) {
  await page.getByRole('button', { name: 'Share this table' }).click();
  const dialog = page.getByRole('dialog', { name: /^Share / });
  await dialog.waitFor();
  await work(dialog);
  await dialog.getByRole('button', { name: 'Done' }).click();
}

/** Whether a cell opens for editing. */
async function opensEditor(page, row) {
  await cell(page, row).dblclick();
  await page.waitForTimeout(400);
  const isOpen = (await page.locator('td [contenteditable="true"], td textarea, td input[type="text"]').count()) > 0;
  await page.keyboard.press('Escape');
  return isOpen;
}

await e2e('sharing a table', async ({ check, client, cleanup, waitFor, openAddress, synced }) => {
  const anas = await openAddress('/', { user: ana });
  await anas.waitForFunction(() => globalThis.__structableSyncClient?.client);
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id); await c.deleteTable(a.t);', { t: table, ids: rows.map((row) => row.id) }, anas).then(() => synced(anas)));
  await client('await c.createTable({ id: a.t, title: a.t }); for (const row of a.rows) await c.createRow(a.t, row.id, { full_name: row.name });', { t: table, rows }, anas);
  await synced(anas);
  await anas.goto(`${new URL(anas.url()).origin}/t/${table}`, { waitUntil: 'domcontentloaded' });
  await cell(anas, rows[1]).waitFor();
  check('its maker may edit it', (await viewOnly(anas).count()) === 0 && await opensEditor(anas, rows[0]));

  // ── Private ──
  const visitor = await openAddress(`/t/${table}`, { isStranger: true });
  await signInScreen(visitor).waitFor();
  check('private: a visitor with the link is asked to sign in, and told why',
    /private, or the link is wrong/.test(await signInScreen(visitor).innerText()) && !(await visitor.content()).includes(rows[0].name));
  const bobs = await openAddress(`/t/${table}`, { user: bob });
  check('…someone signed in reads that it is private', await waitFor(isShown(closed(bobs)), true, SOON));

  // ── Anyone with the link ──
  await inShareDialog(anas, async (dialog) => {
    await dialog.getByLabel('Access of anyone with the link').selectOption('view');
    const preview = dialog.getByRole('group', { name: 'What becomes visible' });
    check('before it opens to everyone, it says what they will see', await waitFor(async () => /2 nodes/.test(await preview.innerText()), true, SOON), (await preview.innerText()).replace(/\s+/g, ' ').slice(0, 200));
    await preview.getByRole('button', { name: 'Open to anyone with the link' }).click();
  });
  await synced(anas);
  check('a globe next to its name shows that it is open', await waitFor(isShown(anas.locator('.table-toolbar .access-globe')), true, SOON));
  check('…it opens by itself where it was closed', await waitFor(isShown(cell(bobs, rows[1])), true, SOON));
  await visitor.reload({ waitUntil: 'domcontentloaded' });
  check('open to anyone: the visitor sees its rows without signing in', await waitFor(isShown(cell(visitor, rows[1])), true, SOON) && (await signInScreen(visitor).count()) === 0);
  check('…marked as view only', await waitFor(isShown(viewOnly(visitor)), true, SOON), await viewOnly(visitor).innerText().catch(() => 'no mark'));
  check('…with nothing to edit or add', !(await opensEditor(visitor, rows[0])) && (await visitor.locator('.add-row-tr, .add-col-button').count()) === 0);
  check('…and is in nobody else’s list of tables', !(await tablesOf(client, bobs)).includes(table));
  const changed = `${rows[0].name}_changed`;
  await client('await c.upsertCellValue(a.id, "full_name", a.value, a.t);', { t: table, id: rows[0].id, value: changed }, anas);
  check('…and following what its owner changes, live', await waitFor(says(visitor, rows[0], changed), true, SOON), await cell(visitor, rows[0]).innerText());

  // ── Closed again ──
  await inShareDialog(anas, (dialog) => dialog.getByLabel('Access of anyone with the link').selectOption(''));
  await synced(anas);
  check('closed again: it goes from the visitor’s open page', await waitFor(async () => (await visitor.content()).includes(changed), false, SOON));
  check('…and says why', await waitFor(async () => (await closedMeanwhile(visitor).isVisible()) || (await signInScreen(visitor).isVisible()), true, SOON));
  check('…from Bob’s too', await waitFor(isShown(closedMeanwhile(bobs)), true, SOON));

  // ── One person ──
  await inShareDialog(anas, async (dialog) => {
    await dialog.getByLabel('Emails of the people to share with').fill(bob.email);
    await dialog.getByLabel('Access of the people added').selectOption('edit');
    await dialog.getByLabel('Email them the link').uncheck();
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  });
  await synced(anas);
  check('shared with Bob: it opens on his page', await waitFor(isShown(cell(bobs, rows[1])), true, SOON));
  check('…and is in his list of tables', (await tablesOf(client, bobs)).includes(table));
  check('…to edit', (await viewOnly(bobs).count()) === 0 && await opensEditor(bobs, rows[1]));
  const bobsName = `${rows[1].name}_bob`;
  await client('await c.upsertCellValue(a.id, "full_name", a.value, a.t);', { t: table, id: rows[1].id, value: bobsName }, bobs);
  check('…and what he changes shows on Ana’s page', await waitFor(says(anas, rows[1], bobsName), true, SOON));

  await inShareDialog(anas, (dialog) => dialog.getByLabel(`Access of ${bob.email}`).selectOption('view'));
  await synced(anas);
  check('made a viewer, Bob can only look', await waitFor(isShown(viewOnly(bobs)), true, SOON) && !(await opensEditor(bobs, rows[1])));

  await inShareDialog(anas, (dialog) => dialog.getByLabel(`Access of ${bob.email}`).selectOption(''));
  await synced(anas);
  check('taken away, it goes from Bob’s page', await waitFor(isShown(closedMeanwhile(bobs)), true, SOON) && !(await bobs.content()).includes(bobsName));
  check('…and from his list of tables', !(await tablesOf(client, bobs)).includes(table));
}, { needsPeople: true });
