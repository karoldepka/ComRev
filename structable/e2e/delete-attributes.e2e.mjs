// Deleting a node (components/tree-table/DeletedNodeAttributes.tsx): the confirmation lists what the node holds,
// read only, so nothing goes unseen; Cancel keeps it.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const amount = `__Test_Claude_del_${stamp}`;
const row = { id: `__Test_Claude_da${stamp}`, name: `__Test_Claude_da_${stamp}` };

await e2e('delete lists attributes', async ({ page, check, client, cleanup }) => {
  cleanup(() => client('await c.deleteCustomColumn(a);', amount));
  await client('await c.createCustomColumn(a.t, { title: a.amount, types: ["numeric"] }, a.amount);', { t: TABLE, amount });
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.amount]: 42 });', { t: TABLE, id: row.id, name: row.name, amount });
  const nameCell = page.locator(`[data-key="cell:${row.id}:full_name"]`);
  await page.locator(`[data-key="cell:${row.id}:${amount}"]`).filter({ hasText: '42' }).waitFor();

  await nameCell.click();
  await page.keyboard.press('Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete node?' });
  await dialog.waitFor();
  const attributes = dialog.getByRole('region', { name: 'Its attributes' });
  check('the confirmation lists the node\'s attributes', await attributes.isVisible());
  const entry = attributes.locator('.deleted-node-attribute').filter({ hasText: amount });
  check('…with the value, read only', (await entry.locator('dd').innerText()).trim() === '42' && (await attributes.locator('input, textarea, select').count()) === 0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  check('Cancel keeps the node', await nameCell.isVisible());
});
