// Sorting by several columns (services/sortLevels.ts): sort by a column, "Then by" another from its menu (ties of
// the first broken by the second, here and on the server after a reload), its header button reverses that level,
// and "Remove from sort" leaves the other.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const group = `__Test_Claude_group_${stamp}`;
const node = (key, groupValue) => ({ id: `__Test_Claude_sl${key}${stamp}`, name: `__Test_Claude_sl_${stamp}_${key}`, groupValue });
const rows = [node('a', 1), node('b', 1), node('c', 2)];
const [a, b, c] = rows;

await e2e('sort levels', async ({ page, check, client, cleanup, waitFor }) => {
  /** Our rows' ids in the order shown. */
  const shownOrder = () => page.evaluate((ids) => {
    const shown = [...document.querySelectorAll('td[data-row]')].map((cell) => cell.getAttribute('data-row'));
    return [...new Set(shown)].filter((id) => ids.includes(id)).join(' ');
  }, rows.map((row) => row.id));
  const order = (...expected) => expected.map((row) => row.id).join(' ');
  const expectOrder = async (name, ...expected) => {
    const ok = await waitFor(shownOrder, order(...expected));
    check(name, ok, ok ? '' : `shows ${await shownOrder()}`);
  };
  const openMenu = async (column, search) => {
    await page.locator(`[data-key^="header:${column}:"]`).first().click({ button: 'right' });
    await page.getByPlaceholder('Search actions…').fill(search);
  };

  cleanup(() => client('await c.deleteCustomColumn(a);', group));
  await client('await c.createCustomColumn(a.t, { title: a.group, types: ["numeric"] }, a.group);', { t: TABLE, group });
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) {
    await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.group]: a.value });', { t: TABLE, id: row.id, name: row.name, group, value: row.groupValue });
  }
  await page.locator(`[data-key="cell:${c.id}:${group}"]`).waitFor();
  check('a column not sorted by shows no sort sign', (await page.locator(`[data-key^="header:${group}:"] .column-sort-button`).count()) === 0);

  await openMenu(group, 'ascending');
  await page.getByRole('button', { name: 'Ascending', exact: true }).click();
  await openMenu('full_name', 'then by');
  await page.getByRole('button', { name: 'Then by descending' }).click();
  await expectOrder('then by breaks the ties of the first sort: b, a, then c', b, a, c);
  check('the header shows the level', (await page.locator(`[data-key^="header:full_name:"] .sort-level`).first().innerText()) === '2');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectOrder('the server sorts the same after a reload', b, a, c);

  await page.locator(`[data-key^="header:full_name:"] .column-sort-button`).first().click();
  await expectOrder('the header button reverses the then-by level: a, b, c', a, b, c);

  await openMenu(group, 'remove from sort');
  await page.getByRole('button', { name: 'Remove from sort' }).click();
  await expectOrder('removing the first level sorts by the next one: a, b, c by name', a, b, c);
  await openMenu('full_name', 'descending');
  await page.getByRole('button', { name: 'Descending', exact: true }).click();
  await expectOrder('…which is now the only one: c, b, a', c, b, a);
});
