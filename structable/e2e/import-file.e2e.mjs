// Importing a file (services/importFile.ts, components/tree-table/ImportDialog.tsx): a CSV's rows become nodes, its
// "Name" column their names, a column of numbers a new number column ("1,234.5" read as 1234.5), a column left out
// stays out; Ctrl+Z takes the rows back.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const score = `__Test_Claude_score_${stamp}`;
const note = `__Test_Claude_note_${stamp}`;
const names = [`__Test_Claude_imp_${stamp}_a`, `__Test_Claude_imp_${stamp}_b`];
const csv = `Name,${score},${note}\n${names[0]},10,first\n${names[1]},"1,234.5",second\n`;

await e2e('import a file', async ({ page, check, client, cleanup, waitFor }) => {
  /** Ids of the rows shown with an imported name. */
  const importedRowIds = () => page.evaluate((wanted) => [...document.querySelectorAll('td[data-row][data-col="full_name"]')]
    .filter((cell) => wanted.some((name) => cell.textContent?.includes(name)))
    .map((cell) => cell.getAttribute('data-row')), names);
  /** The id of the column headed `title`, if shown. */
  const columnIdOf = (title) => page.evaluate((wanted) => {
    const header = [...document.querySelectorAll('th[data-key^="header:"]')].find((cell) => cell.textContent?.includes(wanted));
    return header?.getAttribute('data-key')?.split(':')[1] ?? null;
  }, title);
  cleanup(async () => {
    for (const id of await importedRowIds()) await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id });
    const columnId = await columnIdOf(score);
    if (columnId) await client('await c.deleteCustomColumn(a);', columnId);
  });

  // On its label, at its left: not its menu (☰), wherever the header ends while the table settles.
  await page.locator('[data-key^="header:full_name:"]').first().click({ position: { x: 12, y: 12 } });
  await page.keyboard.press('Alt+Shift+KeyI');
  const dialog = page.getByRole('dialog', { name: 'Import a file' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: `__Test_Claude_${stamp}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await dialog.getByText('The first row holds the column names').waitFor();
  check('the name column goes into the names', await dialog.getByRole('button', { name: 'Where “Name” goes: Full Name' }).isVisible());
  check('the numbers go into a new number column', await dialog.getByRole('button', { name: `Where “${score}” goes: New column “${score}” (numbers)` }).isVisible());

  await dialog.getByRole('button', { name: new RegExp(`^Where “${note}” goes`) }).click();
  await page.keyboard.type('Leave out');
  await page.keyboard.press('Enter');
  check('a column can be left out', await dialog.getByRole('button', { name: `Where “${note}” goes: Leave out` }).isVisible());
  await dialog.getByRole('button', { name: 'Import 2 rows' }).click();

  check('the rows are added', await waitFor(async () => (await importedRowIds()).length, 2));
  const scoreId = await columnIdOf(score);
  check('the new column is added', scoreId !== null);
  check('the column left out is not added', (await columnIdOf(note)) === null);
  const [first, second] = await importedRowIds();
  const cellText = (rowId) => page.locator(`[data-key="cell:${rowId}:${scoreId}"]`).innerText().then((text) => text.trim(), () => '(not shown)');
  check('numbers are numbers', await waitFor(() => cellText(first), '10') && await waitFor(() => cellText(second), '1 234.5'), `${await cellText(first)} / ${await cellText(second)}`);

  await page.keyboard.press('Control+KeyZ');
  check('Ctrl+Z takes the rows back', await waitFor(async () => (await importedRowIds()).length, 0));
});
