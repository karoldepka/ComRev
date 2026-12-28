// Undo of column changes (components/tree-table/useColumnEdits.ts): a deleted column comes back at its place with its
// settings and values, properties go back, two columns grouped by dragging come apart, a deleted group comes back with
// its columns; redo makes each again; the same on the Columns page. Another device and the server follow.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const [first, second, third] = ['one', 'two', 'three'].map((each) => `__Test_Claude_cu_${each}_${stamp}`);
const row = { id: `__Test_Claude_cu${stamp}`, name: `__Test_Claude_cu_${stamp}` };

await e2e('column undo', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  cleanup(async () => {
    const ids = await client('return (await c.fetchCustomColumns(a.t)).filter((each) => String(each.title).includes(a.stamp) || each.id.includes(a.stamp)).map((each) => each.id);', { t: TABLE, stamp });
    for (const id of ids) await client('await c.deleteCustomColumn(a);', id);
  });
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client(`
    await c.createRow(a.t, a.row.id, { full_name: a.row.name });
    for (const column of a.columns) await c.createCustomColumn(a.t, { title: column, types: ['text'] }, column);
    await c.setColumnSetting(a.columns[0], 'required', true, a.t);
    await c.upsertCellValue(a.row.id, a.columns[0], 'kept', a.t);
  `, { t: TABLE, row, columns: [first, second, third] });
  await synced();
  await page.reload({ waitUntil: 'domcontentloaded' });

  const header = (id, onPage = page) => onPage.locator(`[data-key^="header:${id}:"]`).first();
  await header(third).waitFor();
  /** The test's columns as shown, left to right. */
  const order = (onPage = page) => onPage.locator('[data-key^="header:"]').evaluateAll((all, wanted) => all
    .map((each) => ({ id: each.getAttribute('data-key').split(':')[1], left: each.getBoundingClientRect().left }))
    .filter(({ id }) => wanted.includes(id)).sort((one, other) => one.left - other.left).map(({ id }) => id.split('_cu_')[1].split('_')[0]).join(' '), [first, second, third]);
  const columnsOnServer = () => client('return (await c.fetchCustomColumns(a.t)).filter((each) => String(each.title).includes(a.stamp));', { t: TABLE, stamp });
  const orderOnServer = async () => (await columnsOnServer()).filter((each) => [first, second, third].includes(each.id)).map((each) => each.id.split('_cu_')[1].split('_')[0]).join(' ');
  const focusTable = () => page.locator(`[data-key="cell:${row.id}:full_name"]`).click();
  const undo = () => page.keyboard.press('Control+KeyZ');
  const redo = () => page.keyboard.press('Control+KeyY');
  const cellText = (id) => page.locator(`[data-key="cell:${row.id}:${id}"]`).innerText().then((text) => text.trim(), () => '(not shown)');
  const menuAction = async (id, search, name) => {
    await header(id).click({ button: 'right', position: { x: 12, y: 12 } });
    await page.getByPlaceholder('Search actions…').fill(search);
    await page.getByRole('button', { name }).click();
  };
  const deleteColumn = async (id) => {
    await menuAction(id, 'delete column', /Delete column/);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  };

  check('three columns, the first with a value', (await order()) === 'one two three' && (await cellText(first)) === 'kept', `${await order()} / ${await cellText(first)}`);
  await deleteColumn(first);
  check('a column is deleted', await waitFor(() => order(), 'two three'), await order());
  await synced();
  await focusTable();
  await undo();
  check('undo brings it back at its place, with its value', await waitFor(() => order(), 'one two three') && await waitFor(() => cellText(first), 'kept'), `${await order()} / ${await cellText(first)}`);
  await synced();
  const back = (await columnsOnServer()).find((each) => each.id === first);
  check('…on the server too, with its settings', back?.title === first && back?.required === true, JSON.stringify(back ?? null).slice(0, 300));
  check('…and at its place there', await waitFor(orderOnServer, 'one two three'), await orderOnServer());
  await redo();
  check('redo deletes it again', await waitFor(() => order(), 'two three'), await order());
  await undo();
  check('…and undo brings it back again', await waitFor(() => order(), 'one two three'), await order());

  await menuAction(second, 'column properties', 'Column properties…');
  const properties = page.getByRole('dialog', { name: 'Column properties' });
  const renamed = `__Test_Claude_cu_renamed_${stamp}`;
  await properties.getByLabel('Name', { exact: false }).first().fill(renamed);
  await properties.getByRole('checkbox', { name: /^Required/ }).check();
  await properties.getByRole('button', { name: 'Save' }).click();
  const titled = (id) => header(id).innerText().then((text) => text.replace(/\s+/g, ''));
  check('a column is renamed and made required', await waitFor(async () => (await titled(second)).includes(renamed), true), await titled(second));
  await focusTable();
  await undo();
  check('undo takes back both at once', await waitFor(async () => (await titled(second)).includes(second), true)
    && await waitFor(() => page.locator(`[data-key="cell:${row.id}:${second}"]`).getAttribute('aria-invalid').then((value) => value === 'true'), false), await titled(second));

  await header(second).dragTo(header(third), { sourcePosition: { x: 12, y: 12 } });
  const groups = () => page.locator('[data-key^="header:"]').filter({ hasText: ' / ' }).count();
  check('a column dropped on another makes a group of both', await waitFor(groups, 1), String(await groups()));
  await synced();
  const groupedOnServer = async () => (await columnsOnServer()).filter((each) => each.parent_ids?.length > 0).map((each) => each.id).sort().join();
  check('…saved', await waitFor(groupedOnServer, [second, third].sort().join()), await groupedOnServer());
  const groupId = (await columnsOnServer()).find((each) => each.is_group)?.id ?? '';
  await focusTable();
  await undo();
  check('undo takes the group apart, each column where it was', await waitFor(groups, 0) && await waitFor(() => order(), 'one two three'), await order());
  await synced();
  check('…on the server too', (await groupedOnServer()) === '' && !(await columnsOnServer()).some((each) => each.is_group), JSON.stringify((await columnsOnServer()).map((each) => [each.id, each.parent_ids])));
  check('…in the same order there', await waitFor(orderOnServer, 'one two three'), await orderOnServer());
  await redo();
  check('redo groups them again', await waitFor(groups, 1));
  await menuAction(groupId, 'ungroup', /^Ungroup/);
  check('Ungroup leaves the columns of the group', await waitFor(groups, 0) && (await order()).split(' ').length === 3, await order());
  await focusTable();
  await undo();
  check('undo brings the group back', await waitFor(groups, 1));
  await synced();
  check('…with its columns in it', await waitFor(groupedOnServer, [second, third].sort().join()), await groupedOnServer());
  const other = await openPage();
  check('another device sees the same', await waitFor(() => other.locator('[data-key^="header:"]').filter({ hasText: ' / ' }).count(), 1, { tries: 60 })
    && await waitFor(async () => (await order(other)).split(' ').length, 3), await order(other));

  await other.goto(`${new URL(other.url()).origin}/t/${TABLE}/columns`);
  const line = other.locator(`[data-key="cell:${first}:full_name"]`).first();
  await line.click();
  await other.keyboard.press('Delete');
  await other.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  check('the Columns page deletes a column', await waitFor(() => line.count(), 0));
  await other.locator('[data-key$=":full_name"][data-key^="cell:"]').first().click();
  await other.keyboard.press('Control+KeyZ');
  check('…and undo brings it back there', await waitFor(() => line.count(), 1));
  await synced(other);
  check('…with its settings, and here', (await columnsOnServer()).find((each) => each.id === first)?.required === true && await waitFor(async () => (await order()).startsWith('one'), true, { tries: 60 }), await order());
});
