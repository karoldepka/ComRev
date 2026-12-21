// Several nodes selected: Tab indents them all (the last children, in order, of the node above the first), Shift+Tab
// outdents them all (right after their parent, in order), they stay selected for the next press, and Ctrl+Z undoes
// the whole move at once. Unit tests: tree-table/outlinerGroup.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const rows = ['a', 'b', 'c', 'd'].map((letter) => ({ id: `__Test_Claude_in${letter}${stamp}`, name: `__Test_Claude_in_${letter}_${stamp}` }));
const [a, b, c, d] = rows;
const ROW_NUMBER = '__row_num__';

await e2e('indent the selected nodes', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const numberCell = (row) => page.locator(`tr[data-path-key$="${row.id}"] [data-key$=":${ROW_NUMBER}"]`).first();
  await numberCell(d).waitFor();
  /** Where each node shows: its path of ids (parent/child), in the order shown. */
  const shownPaths = () => page.evaluate((ids) => [...document.querySelectorAll('tbody tr[data-path-key]')]
    .map((tr) => tr.getAttribute('data-path-key'))
    .filter((key) => ids.some((id) => key.endsWith(id))), rows.map((row) => row.id));
  const expect = (...paths) => JSON.stringify(paths);
  const showing = async (expected) => waitFor(async () => JSON.stringify(await shownPaths()), expected);
  const childrenOnServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.find((row) => row.id === a.id)?.parent_child ?? [];
  `, { t: TABLE, q: stamp, id: a.id });

  check('the four nodes show in order at the top level', await showing(expect(a.id, b.id, c.id, d.id)), JSON.stringify(await shownPaths()));
  await numberCell(b).click();
  await numberCell(c).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Tab');
  const indented = expect(a.id, `${a.id}/${b.id}`, `${a.id}/${c.id}`, d.id);
  check('Tab indents both selected nodes under the node above, in order', await showing(indented), JSON.stringify(await shownPaths()));
  check('…on the server too', await waitFor(async () => JSON.stringify(await childrenOnServer()), JSON.stringify([b.id, c.id]), { tries: 20, stepMs: 1000 }),
    JSON.stringify(await childrenOnServer()));
  const selectedRows = () => page.evaluate(() => new Set([...document.querySelectorAll('tbody .cell-selected')].map((cell) => cell.closest('tr')?.getAttribute('data-path-key'))).size);
  check('…and both stay selected', (await selectedRows()) === 2, String(await selectedRows()));

  await page.keyboard.press('Shift+Tab');
  const outdented = expect(a.id, b.id, c.id, d.id);
  check('Shift+Tab outdents both, right after their parent, in order', await showing(outdented), JSON.stringify(await shownPaths()));
  check('…on the server too', await waitFor(async () => JSON.stringify(await childrenOnServer()), '[]', { tries: 20, stepMs: 1000 }));

  await page.keyboard.press('Control+Z');
  check('Ctrl+Z undoes the whole outdent at once', await showing(indented), JSON.stringify(await shownPaths()));
});
