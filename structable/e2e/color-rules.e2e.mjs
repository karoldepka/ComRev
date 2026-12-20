// Color rules (services/viewColors.ts, components/ColorRulesDialog.tsx): "Color cells…" in a column's menu sets
// rules; a cell whose value meets one gets its color, here and on another device once synced; Ctrl+Z takes them back.
import { e2e, runStamp, TABLE } from './harness.mjs';

const COLUMN = 'full_name';
const stamp = runStamp();
const row = { id: `__Test_Claude_cr${stamp}`, name: `__Test_Claude_cr_${stamp}` };
const colorOf = async (cell) => (await cell.getAttribute('class'))?.match(/cell-color-(\w+)/)?.[1] ?? null;

await e2e('color rules', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  const cell = page.locator(`[data-key="cell:${row.id}:${COLUMN}"]`);
  cleanup(() => client('await c.setViewColumnOption(a.t, "column_colors", a.column, null);', { t: TABLE, column: COLUMN }));
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await cell.waitFor();
  check('no color before any rule', (await colorOf(cell)) === null);

  await page.locator(`[data-key^="header:${COLUMN}:"]`).first().click({ button: 'right' });
  // A rare entry (under More…) until the column has rules: found by the menu's search.
  await page.getByPlaceholder('Search actions…').fill('color');
  await page.getByRole('button', { name: 'Color cells…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Colors of column/ });
  await dialog.getByLabel('Rule 1', { exact: true }).fill(`contains cr_${stamp}`);
  await dialog.getByRole('radio', { name: 'Purple' }).click();
  check('the preview counts the cell', await dialog.getByText(/^1 of \d+ loaded cells$/).isVisible());
  await dialog.getByRole('button', { name: 'Save' }).click();
  check('the cell gets the rule\'s color', await waitFor(() => colorOf(cell), 'purple'));

  await synced();
  const other = await openPage();
  const otherCell = other.locator(`[data-key="cell:${row.id}:${COLUMN}"]`);
  await otherCell.waitFor();
  check('another device shows the color', await waitFor(() => colorOf(otherCell), 'purple'));

  await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: TABLE, id: row.id, name: `__Test_Claude_renamed_${stamp}` });
  check('a value no longer meeting the rule loses the color', await waitFor(() => colorOf(cell), null));
  check('…on the other device too', await waitFor(() => colorOf(otherCell), null));

  await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: TABLE, id: row.id, name: row.name });
  await waitFor(() => colorOf(cell), 'purple');
  await cell.click();
  await page.keyboard.press('Control+KeyZ');
  check('Ctrl+Z removes the rules', await waitFor(() => colorOf(cell), null));
});
