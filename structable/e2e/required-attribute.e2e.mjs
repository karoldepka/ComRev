// A required attribute (column setting `required`, components/RequiredCheckbox.tsx): set in Column properties, synced;
// a cell empty from before is marked, a filled one is not and can't be emptied; a node is not added without it: the Add
// dialog lists it first and asks for it, also when Enter adds the node; one that lacks it is not duplicated.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const column = `__Test_Claude_req_${stamp}`;
const row = { id: `__Test_Claude_rq${stamp}`, name: `__Test_Claude_rq_${stamp}` };
const name = `__Test_Claude_rqnew_${stamp}`;

await e2e('required attribute', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  cleanup(() => client('await c.deleteCustomColumn(a);', column));
  await client('await c.createCustomColumn(a.t, { title: a.column, types: ["text"] }, a.column);', { t: TABLE, column });
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const header = page.locator(`[data-key^="header:${column}:"]`).first();
  await header.waitFor();
  const cellOn = (onPage) => onPage.locator(`[data-key="cell:${row.id}:${column}"]`);
  const marked = (onPage) => cellOn(onPage).getAttribute('aria-invalid').then((value) => value === 'true', () => false);
  await cellOn(page).waitFor();
  check('an empty cell is not marked while the attribute is optional', !(await marked(page)));

  await header.click({ button: 'right' });
  await page.getByPlaceholder('Search actions…').fill('column properties');
  await page.getByRole('button', { name: 'Column properties…' }).click();
  const properties = page.getByRole('dialog', { name: 'Column properties' });
  await properties.getByRole('checkbox', { name: /^Required/ }).check();
  await properties.getByRole('button', { name: 'Save' }).click();
  check('the empty cell is marked once it is required', await waitFor(() => marked(page), true));
  check('…saying what is missing', /is required/.test(await cellOn(page).getAttribute('title') ?? ''));

  await synced();
  const other = await openPage();
  await cellOn(other).waitFor();
  check('another device marks it too', await waitFor(() => marked(other), true, { tries: 60 }));

  await client('await c.upsertCellValue(a.id, a.column, "filled", a.t);', { t: TABLE, id: row.id, column });
  check('a filled cell is not marked', await waitFor(() => marked(page), false));

  const valueOf = () => cellOn(page).innerText().then((text) => text.trim());
  const said = (text) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first().isVisible();
  await cellOn(page).click();
  await page.keyboard.press('Backspace');
  check('Backspace does not empty a required cell', await waitFor(() => said('is required'), true) && (await valueOf()) === 'filled', await valueOf());
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  // Escape asks whether to throw the change away; once more: yes.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  check('…nor does deleting its text in the editor', await waitFor(valueOf, 'filled'), await valueOf());
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('changed');
  await page.keyboard.press('Enter');
  check('…but it can be changed', await waitFor(valueOf, 'changed'), await valueOf());

  const addDialog = page.getByRole('dialog', { name: 'Add row' });
  const rowCount = () => page.locator('tbody tr[data-row-id]').count();
  const before = await rowCount();
  await cellOn(page).click();
  await page.keyboard.press('Control+Enter');
  check('Ctrl+Enter asks for it in the Add dialog', await waitFor(() => addDialog.isVisible(), true));
  await addDialog.getByRole('button', { name: 'Cancel' }).click();
  check('…and adds nothing when that is cancelled', await waitFor(() => addDialog.isVisible(), false) && (await rowCount()) === before, `${before} rows`);

  const lacking = { id: `__Test_Claude_rl${stamp}`, name: `__Test_Claude_rl_${stamp}` };
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: lacking.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: lacking.id, name: lacking.name });
  const lackingName = page.locator(`[data-key="cell:${lacking.id}:full_name"]`);
  if (!(await waitFor(() => lackingName.isVisible(), true, { tries: 8 }))) await page.reload();
  await lackingName.click({ button: 'right' });
  await page.getByPlaceholder('Search actions…').fill('duplicate');
  await page.keyboard.press('Enter');
  check('a node that lacks it is not duplicated, and why is said', await waitFor(() => said(`“${lacking.name}” has no`), true));
  check('…and there is still one of it', (await page.locator('[data-key^="cell:"][data-key$=":full_name"]').filter({ hasText: lacking.name }).count()) === 1);

  await page.getByRole('button', { name: /^Add node under/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Add row' });
  const field = dialog.getByLabel(column, { exact: true });
  check('the Add dialog lists it first', (await dialog.locator('.new-node-attribute-input').first().getAttribute('aria-label')) === column);
  await dialog.getByLabel('Full Name').click();
  await page.keyboard.type(name);
  await dialog.getByRole('button', { name: 'Add row' }).click();
  check('left empty, the node is not added yet', await dialog.isVisible());
  check('…and the dialog says it is required', await dialog.getByRole('alert').filter({ hasText: /^Required/ }).isVisible());
  await field.fill('given');
  await field.press('Enter');
  check('given a value, the node is added', await waitFor(() => dialog.isVisible(), false));
  const nameCell = page.locator('[data-key^="cell:"][data-key$=":full_name"]').filter({ hasText: name });
  await nameCell.first().waitFor();
  const newId = (await nameCell.first().getAttribute('data-key')).split(':')[1];
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: newId }));
  check('…with it', await waitFor(() => page.locator(`[data-key="cell:${newId}:${column}"]`).innerText().catch(() => ''), 'given'));
});
