// A column header clicked selects its whole column; a '#' cell its whole row, the '#' header every cell (as in Google
// Sheets); Shift extends to whole columns / rows. Delete with a whole column selected deletes no node. Unit tests: hooks/useTableSelection.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const rows = ['a', 'b', 'c'].map((letter) => ({ id: `__Test_Claude_sl${letter}${stamp}`, name: `__Test_Claude_sl_${letter}_${stamp}` }));
const ROW_NUMBER = '__row_num__';
// The empty column at the end that adds a column: no cell of a node, never selected.
const realCell = '[data-key^="cell:"]:not([data-key$=":__add-col__"])';

await e2e('select whole columns and rows', async ({ page, check, client, cleanup }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await page.locator(`[data-key="cell:${rows[2].id}:full_name"]`).waitFor();

  const selected = () => page.evaluate(() => [...document.querySelectorAll('.cell-selected')].map((cell) => cell.getAttribute('data-key')));
  const shownRows = await page.locator('tbody tr[data-path-key]').count();
  const shownColumns = await page.locator(`tr[data-path-key="${rows[0].id}"] td${realCell}`).count();

  await page.locator('th[data-key^="header:full_name:"] .col-label').first().click();
  const column = await selected();
  check('a header click selects every cell of its column', column.length === shownRows && column.every((key) => key.endsWith(':full_name')),
    `${column.length} of ${shownRows}`);

  await page.keyboard.press('Delete');
  await page.waitForTimeout(500);
  check('Delete with a whole column selected asks to delete no node', (await page.getByRole('dialog').count()) === 0);
  await page.keyboard.press('Escape');

  await page.locator(`[data-key="cell:${rows[0].id}:${ROW_NUMBER}"]`).click();
  const row = await selected();
  const rowCells = await page.evaluate(({ id, cells }) => [...document.querySelectorAll(`tr[data-path-key="${id}"] td${cells}`)]
    .map((cell) => cell.getAttribute('data-key')), { id: rows[0].id, cells: realCell });
  check('a # cell click selects every cell of its row', row.length === shownColumns && row.every((key) => key.startsWith(`cell:${rows[0].id}:`)),
    `${row.length} of ${shownColumns}; not selected: ${rowCells.filter((key) => !row.includes(key)).join(', ')}`);

  await page.locator(`[data-key="cell:${rows[2].id}:${ROW_NUMBER}"]`).click({ modifiers: ['Shift'] });
  const threeRows = await selected();
  check('Shift on another # cell selects the whole rows between', threeRows.length === shownColumns * 3, `${threeRows.length}`);

  await page.locator(`th[data-key="header:${ROW_NUMBER}:0"]`).first().click();
  const all = (await selected()).filter((key) => key.startsWith('cell:'));
  check('the # header selects every cell, as a spreadsheet’s corner', all.length === shownRows * shownColumns, `${all.length} of ${shownRows * shownColumns}`);
});
