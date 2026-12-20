// Rollup formulas in the app: a calculated column adding its own value over the nodes under each row
// (`_.hours + SUM(children.total)`) and `SUM(descendants.hours)`; a grandchild's change updates the parent at once.
// Unit tests of the same: services/columnFormulas.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const hours = `__Test_Claude_hours_${stamp}`;
const total = `__Test_Claude_total_${stamp}`;
const under = `__Test_Claude_under_${stamp}`;
const node = (key, value) => ({ id: `__Test_Claude_ru${key}${stamp}`, name: `__Test_Claude_ru_${key}_${stamp}`, value });
const parent = node('p', 1);
const childA = node('a', 2);
const childB = node('b', 3);
const grandchild = node('g', 4);

await e2e('rollup formulas', async ({ page, check, client, cleanup, waitFor }) => {
  const cellText = (pathKey, column) => page.locator(`[data-key="cell:${pathKey}:${column}"]`).first().innerText()
    .then((text) => text.trim(), () => '(not shown)');
  const expectCell = async (name, pathKey, column, expected) => {
    const shown = await waitFor(() => cellText(pathKey, column), expected);
    check(name, shown, shown ? '' : `shows ${await cellText(pathKey, column)}`);
  };

  cleanup(() => client('for (const id of a.columns) await c.deleteCustomColumn(id);', { columns: [under, total, hours] }));
  await client(`
    await c.createCustomColumn(a.t, { title: a.hours, types: ['numeric'] }, a.hours);
    await c.createCustomColumn(a.t, { title: a.total, expression: '_.' + a.hours + ' + SUM(children.' + a.total + ')' }, a.total);
    await c.createCustomColumn(a.t, { title: a.under, expression: 'SUM(descendants.' + a.hours + ')' }, a.under);
  `, { t: TABLE, hours, total, under });
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [grandchild, childB, childA, parent].map((row) => row.id) }));
  for (const row of [parent, childA, childB, grandchild]) {
    await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.hours]: a.value });', { t: TABLE, id: row.id, name: row.name, hours, value: row.value });
  }
  await client(`
    await c.placeRelationItem(a.t, a.p, 'parent_child', a.a, '', '');
    await c.placeRelationItem(a.t, a.p, 'parent_child', a.b, a.a, '');
    await c.placeRelationItem(a.t, a.b, 'parent_child', a.g, '', '');
  `, { t: TABLE, p: parent.id, a: childA.id, b: childB.id, g: grandchild.id });
  // Read again: the outline as the server keeps it, not only as this tab made it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator(`[data-key="cell:${parent.id}:full_name"]`).waitFor();

  await expectCell('the column rolls up over itself: 1 + 2 + (3 + 4)', parent.id, total, '10');
  await expectCell('SUM(descendants.hours) adds everything under it: 2 + 3 + 4', parent.id, under, '9');
  await expectCell('a child’s own total: 3 + 4', `${parent.id}/${childB.id}`, total, '7');
  await client('await c.upsertCellValue(a.g, a.hours, 10, a.t);', { t: TABLE, g: grandchild.id, hours });
  await expectCell('a grandchild’s change updates the parent: 1 + 2 + (3 + 10)', parent.id, total, '16');
  check('no formula cell is an error', (await page.locator('.cell-error').count()) === 0);
});
