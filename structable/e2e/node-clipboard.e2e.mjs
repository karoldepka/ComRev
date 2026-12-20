// The node clipboard (components/tree-table/useNodeClipboard.tsx): Ctrl+Shift+D duplicates below the original;
// Ctrl+C of two nodes and Ctrl+V on another pastes copies inside it, which get the cursor, all selected, focus in
// the table; pasting again warns ("already has"); Ctrl+X fades a node and Ctrl+V moves it, also next to a namesake.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const node = (key) => ({ id: `__Test_Claude_nc${key}${stamp}`, name: `__Test_Claude_nc_${key}_${stamp}` });
const source = node('source');
const second = node('second');
const target = node('target');

await e2e('node clipboard', async ({ page, check, client, cleanup }) => {
  const nameCell = (row) => page.locator(`[data-key^="cell:"][data-key$="${row.id}:full_name"]`).first();
  /** Path keys of the rows on screen whose name is `name`. */
  const pathsNamed = (name) => page.locator('tr[data-path-key]', { hasText: name }).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-path-key')));
  const toast = (text) => page.locator('[data-sonner-toast]', { hasText: text }).first();
  const settle = () => page.waitForTimeout(800);

  // Copies get new ids: every row of this run is found by its name's stamp.
  cleanup(async () => {
    const ids = await page.locator('tr[data-row-id]', { hasText: stamp }).evaluateAll((rows) => [...new Set(rows.map((row) => row.getAttribute('data-row-id')))]);
    await client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [...new Set([...ids, source.id, second.id, target.id])] });
  });
  for (const row of [source, second, target]) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await nameCell(target).waitFor();

  await nameCell(source).click();
  await page.keyboard.press('Control+Shift+KeyD');
  await settle();
  const duplicated = await pathsNamed(source.name);
  check('Ctrl+Shift+D duplicates the node', duplicated.length === 2, JSON.stringify(duplicated));

  await nameCell(source).click();
  await nameCell(second).click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+KeyC');
  await toast('Copied 2 nodes').waitFor({ timeout: 10_000 });
  await nameCell(target).click();
  await page.keyboard.press('Control+KeyV');
  await settle();
  const inside = (await pathsNamed(source.name)).filter((path) => path.includes(target.id));
  check('Ctrl+C, Ctrl+V pastes copies inside the target', inside.length === 1, JSON.stringify(inside));
  const focus = await page.evaluate(() => ({
    selected: [...document.querySelectorAll('.cell-selected')].map((cell) => cell.closest('tr')?.getAttribute('data-path-key')),
    focused: Boolean(document.activeElement?.contains(document.querySelector('.cell-selected'))),
  }));
  const pastedSelected = focus.selected.filter((path) => path?.startsWith(`${target.id}/`));
  check('the pasted nodes get the cursor, all selected, focus in the table',
    pastedSelected.length === 2 && focus.selected.length === 2 && focus.focused, JSON.stringify(focus));

  await nameCell(target).click();
  await page.keyboard.press('Control+KeyV');
  check('pasting again warns that the target already has it', await toast('already has').waitFor({ timeout: 8000 }).then(() => true, () => false));

  await nameCell(source).click();
  await page.keyboard.press('Control+KeyX');
  await toast('Cut').waitFor({ timeout: 10_000 });
  check('Ctrl+X fades the cut node', (await page.locator(`tr.row-cut[data-row-id="${source.id}"]`).count()) === 1);
  // The target already has a copy of the same name: a move makes no duplicate, so no warning.
  await nameCell(target).click();
  await page.keyboard.press('Control+KeyV');
  await settle();
  const moved = await page.locator(`tr[data-row-id="${source.id}"]`).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-path-key')));
  check('Ctrl+V moves the cut node inside the target', moved.length === 1 && moved[0].includes(target.id), JSON.stringify(moved));
});
