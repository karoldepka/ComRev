// A table kept in a Google Sheet (docs/google-sheets.md): linked in the dialog, written by the server into a tab of its
// own (here in a stand-in for Google, standInGoogle.mjs), followed by later changes, and left as it is once unlinked.
import { e2e, runStamp, TABLE } from './harness.mjs';
import { SPREADSHEET } from './standInGoogle.mjs';

const stamp = runStamp();
const row = { id: `__Test_Claude_gs${stamp}`, name: `__Test_Claude_gs_${stamp}` };
const HIDDEN = 'when_created';
const HIDDEN_TITLE = 'When Created';
/** The server writes 5 s after the last change. */
const WRITTEN = { tries: 80 };

await e2e('google sheet', async ({ page, check, client, cleanup, waitFor, openTab, synced }) => {
  const tabs = async () => (await fetch(`${process.env.E2E_GOOGLE}/tabs`)).json();
  const ownTab = async () => (await tabs()).find((tab) => tab.title === TABLE);
  const names = async () => (await ownTab())?.rows.flat() ?? [];
  const has = async (name) => (await names()).includes(name);
  const openDialog = async (onPage = page) => {
    // The actions are in a menu on narrow screens, and in the footer on wide ones.
    const action = onPage.getByRole('button', { name: /^Google Sheet/ });
    if (!(await action.isVisible())) await onPage.getByRole('button', { name: /^Actions/ }).click();
    await action.click();
    return onPage.getByRole('dialog', { name: /Google Sheet/ });
  };
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  cleanup(() => client('await c.setGoogleSheet(a, null);', TABLE));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const hiddenCell = page.locator(`[data-key="cell:${row.id}:${HIDDEN}"]`);
  await hiddenCell.click();
  await page.keyboard.press('Control+Alt+Digit0');
  await hiddenCell.waitFor({ state: 'detached' });

  const dialog = await openDialog();
  await dialog.getByText('sheets@example.iam.gserviceaccount.com').waitFor();
  check('the dialog says whom to share the sheet with', true);
  const address = dialog.getByLabel(/Paste the address/);
  const link = dialog.getByRole('button', { name: 'Keep it in this sheet' });
  await address.fill('https://example.com/my-sheet');
  check('what is no sheet’s address is refused', (await address.getAttribute('aria-invalid')) === 'true' && (await link.isDisabled()));
  await address.fill(`https://docs.google.com/spreadsheets/d/${SPREADSHEET}/edit#gid=0`);
  await address.press('Enter');

  const status = dialog.getByRole('status');
  check('it becomes up to date', await waitFor(async () => /^Up to date: \d+ rows?, written/.test(await status.textContent()), true, WRITTEN), await status.textContent());
  check('the sheet has the row, in a tab of the table', await has(row.name));
  const head = async () => (await ownTab()).rows[0];
  check('without the column that is hidden here', !(await head()).includes(HIDDEN_TITLE) && (await head()).length > 1, (await head()).join(' | '));
  check('the sheet’s other tab is as it was', JSON.stringify((await tabs())[0]) === JSON.stringify({ title: 'Budget', notes: [], rows: [['mine']] }));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  await page.keyboard.press('Control+KeyZ');
  await hiddenCell.waitFor();
  const useShown = (await openDialog()).getByRole('button', { name: 'Use the columns shown here now' });
  await useShown.click();
  check('with one click it takes the columns shown now', await waitFor(async () => (await head()).includes(HIDDEN_TITLE), true, WRITTEN), (await head()).join(' | '));
  check('which is not offered any more', (await useShown.count()) === 0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  const notes = async () => (await ownTab()).notes.join(' | ');
  cleanup(() => client('await c.deleteRemark(a);', `${row.id}_note`));
  await client('await c.upsertRemark(a.id, "comment", "Is it <b>so</b>?", [{ table_id: a.t, row_id: a.row, column_id: "full_name" }]);', { t: TABLE, id: `${row.id}_note`, row: row.id });
  await synced();
  check('comments are not in it unless asked for', (await notes()) === '');
  const withNotes = (await openDialog()).getByRole('checkbox', { name: /notes and comments/ });
  await withNotes.check();
  check('once they are, they are on its cells', await waitFor(notes, 'Comment: Is it so?', WRITTEN), await notes());
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/google-sheet.png` });
  await withNotes.uncheck();
  check('and they go when not wanted any more', await waitFor(notes, '', WRITTEN), await notes());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  const formula = `=1+1 ${row.name}`;
  await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: TABLE, id: row.id, name: formula });
  check('a later change follows, with no dialog open', await waitFor(() => has(formula), true, WRITTEN));
  check('and replaces what was there', !(await has(row.name)));

  const other = await openTab();
  const otherDialog = await openDialog(other);
  check('the dialog of another tab knows of it', await otherDialog.getByRole('button', { name: 'Stop syncing' }).isVisible());
  await otherDialog.getByRole('button', { name: 'Stop syncing' }).click();
  await otherDialog.getByLabel(/Paste the address/).waitFor();
  await synced(other);
  await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: TABLE, id: row.id, name: row.name });
  await synced();
  await page.waitForTimeout(8000);
  check('once stopped, the sheet stays as it was', (await has(formula)) && !(await has(row.name)));
}, { needsGoogle: true });
