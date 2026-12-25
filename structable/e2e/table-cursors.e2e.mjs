// Others' cursors in a table, live (components/tree-table/useTablePresence.ts): another machine's cursor shows as a
// frame in its colour with its name, its selection tinted; it follows when they move, and goes when they leave.
// Unit tests: tree-table/tablePresence.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const rows = ['a', 'b'].map((letter) => ({ id: `__Test_Claude_tc${letter}${stamp}`, name: `__Test_Claude_tc_${letter}_${stamp}` }));

await e2e('table cursors', async ({ page, check, client, cleanup, waitFor, openPage }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const other = await openPage();
  const nameCell = (onPage, row) => onPage.locator(`[data-key$="${row.id}:full_name"]`).first();
  await nameCell(page, rows[1]).waitFor();
  await nameCell(other, rows[1]).waitFor();
  /** How this page shows a cell: its frame and the name tag in its corner. */
  const looks = (row) => nameCell(page, row).evaluate((cell) => ({
    frame: getComputedStyle(cell).boxShadow,
    tag: getComputedStyle(cell, '::after').content,
  }));
  const framed = async (row) => /inset/.test((await looks(row)).frame);

  await nameCell(other, rows[0]).click();
  check('another machine’s cursor shows here, framed in its colour', await waitFor(() => framed(rows[0]), true, { tries: 20, stepMs: 500 }),
    JSON.stringify(await looks(rows[0])));
  const tag = (await looks(rows[0])).tag;
  check('…with its name in the corner', tag !== 'none' && tag.length > 2, tag);

  await other.keyboard.press('ArrowDown');
  check('it follows when they move', await waitFor(async () => (await framed(rows[1])) && !(await framed(rows[0])), true, { tries: 20, stepMs: 500 }),
    JSON.stringify([await looks(rows[0]), await looks(rows[1])]));

  await other.close();
  check('it goes when they leave', await waitFor(async () => !(await framed(rows[1])), true, { tries: 20, stepMs: 500 }));
});
