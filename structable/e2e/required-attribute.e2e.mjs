// A required attribute (column setting `required`, components/RequiredCheckbox.tsx): set in Column properties, synced;
// an empty cell of it is marked (never refused), a filled one is not; the Add dialog lists it first and asks for it.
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
