// Adding a node (components/AddRowDialog.tsx, tree-table/NewNodeAttributeFields.tsx): the dialog lists every attribute
// of the new node, searchable by name; a value that can't be read keeps the dialog open with its box marked; the values
// typed land in the new node's cells. A reference attribute (like Person) is picked with the picker its cells use.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const amount = `__Test_Claude_attr_${stamp}`;
const name = `__Test_Claude_na_${stamp}`;
const person = `__Test_Claude_person_${stamp}`;
const target = { id: `__Test_Claude_nat${stamp}`, name: `__Test_Claude_nat_${stamp}` };

await e2e('new node attributes', async ({ page, check, client, cleanup, waitFor, synced }) => {
  // The node to pick exists on the server before the column that links to it (its picker reads them then).
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: target.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: target.id, name: target.name });
  await synced();
  cleanup(() => client('await c.deleteCustomColumn(a);', amount));
  await client('await c.createCustomColumn(a.t, { title: a.amount, types: ["numeric"] }, a.amount);', { t: TABLE, amount });
  cleanup(() => client('await c.deleteCustomColumn(a);', person));
  await client('await c.createCustomColumn(a.t, { title: a.person, types: ["reference"], ref_table_id: a.t }, a.person);', { t: TABLE, person });
  await page.locator(`[data-key^="header:${amount}:"]`).first().waitFor();
  await page.locator(`[data-key^="header:${person}:"]`).first().waitFor();
  await page.locator(`[data-key="cell:${target.id}:full_name"]`).waitFor();

  await page.getByRole('button', { name: /^Add node under/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Add row' });
  const field = dialog.getByLabel(amount, { exact: true });
  check('the dialog lists the attribute', await field.isVisible());

  // A short window: the dialog scrolls, and the notice of a same-named row shows whole (it was squeezed to a sliver).
  await page.setViewportSize({ width: 1600, height: 560 });
  await dialog.getByLabel('Full Name').click();
  await page.keyboard.type(target.name);
  const similar = dialog.locator('.dialog-similar-rows');
  check('a row with the same name is pointed out', await waitFor(() => similar.isVisible(), true));
  const notice = await similar.evaluate((box) => ({ shown: box.clientHeight, content: box.scrollHeight }));
  check('…in full, not squeezed by the dialog', notice.shown >= Math.min(notice.content, 100), JSON.stringify(notice));
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.setViewportSize({ width: 1600, height: 900 });
  const search = dialog.getByPlaceholder('Search attributes…');
  await search.fill('zzqq');
  check('searching another name hides it', await waitFor(() => field.isVisible(), false));
  check('…and says nothing matches', await dialog.getByText('No attribute matches “zzqq”.').isVisible());
  await search.fill(`claude attr ${stamp}`);
  check('searching its name shows it', await waitFor(() => field.isVisible(), true));
  await search.press('Enter');
  check('Enter puts the cursor in its box', await waitFor(() => field.evaluate((input) => input === document.activeElement), true));

  await page.keyboard.type('many');
  await dialog.getByLabel('Full Name').click();
  await page.keyboard.type(name);
  await dialog.getByRole('button', { name: 'Add row' }).click();
  check('a value that is no number keeps the dialog open', await dialog.isVisible());
  check('…and says why under its box', await dialog.getByRole('alert').filter({ hasText: 'not a number' }).isVisible());
  check('…with the cursor in that box', await waitFor(() => field.evaluate((input) => input === document.activeElement), true));

  await search.fill('');
  await dialog.getByRole('button', { name: person, exact: true }).click();
  const picker = page.locator('.item-picker');
  await picker.getByPlaceholder('Search…').fill(target.name);
  await picker.getByText(target.name, { exact: true }).first().click();
  check('the picked node shows in the dialog', await waitFor(() => dialog.getByRole('button', { name: `Remove ${target.name}` }).isVisible(), true));

  await field.fill('1234.5');
  await field.press('Enter');
  check('Enter adds the node', await waitFor(() => dialog.isVisible(), false));
  const nameCell = page.locator(`[data-key^="cell:"][data-key$=":full_name"]`).filter({ hasText: name });
  await nameCell.first().waitFor();
  const rowId = (await nameCell.first().getAttribute('data-key')).split(':')[1];
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: rowId }));
  const amountCell = page.locator(`[data-key="cell:${rowId}:${amount}"]`);
  const digits = () => amountCell.innerText().then((text) => text.replace(/\D/g, ''), () => '');
  check('the new node has the typed value', await waitFor(digits, '12345'));
  const personCell = page.locator(`[data-key="cell:${rowId}:${person}"]`);
  check('…and refers to the picked node', await waitFor(() => personCell.innerText().then((text) => text.includes(target.name), () => false), true));
});
