// "+ New node “…”" in the search (Ctrl+Alt+F, components/tree-table/GlobalSearchDialog.tsx) opens the same Add row
// dialog as the add button (components/AddRowDialog.tsx): named as searched, the typing going on in its Full Name
// (the search closing does not take the focus back to the table); Enter adds the node, the cursor on it.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const name = `__Test_Claude_sn_${stamp}`;
const typedMore = ' more';

await e2e('search new node', async ({ page, check, client, cleanup, waitFor }) => {
  const onServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.filter((row) => String(row.full_name ?? '').includes(a.q)).map((row) => ({ id: row.id, name: row.full_name }));
  `, { t: TABLE, q: stamp });
  cleanup(async () => { for (const row of await onServer()) await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }); });

  // The table may have no rows (a new tests' database): its name column's header takes the keys.
  // On its label, at its left: not its menu (☰), wherever the header ends while the table settles.
  await page.locator('[data-key^="header:full_name:"]').first().click({ position: { x: 12, y: 12 } });
  await page.keyboard.press('Control+Alt+KeyF');
  await page.keyboard.type(name);
  await page.getByText(`New node “${name}”`).click();
  const dialog = page.getByRole('dialog', { name: 'Add row' });
  check('"+ New node" opens the Add row dialog (as the add button does)', await waitFor(() => dialog.isVisible(), true));
  const fullName = dialog.getByLabel('Full Name');
  check('…named as searched', ((await fullName.innerText()) || '').trim() === name, await fullName.innerText());
  check('…with the place and class choices of the add button', await dialog.getByText('Add under').isVisible().catch(() => false)
    || (await dialog.locator('select').count()) > 0);
  // The search gives the focus back once it is gone (a moment later): the dialog keeps it.
  await page.waitForTimeout(300);
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
  check('the typing goes on in the Full Name', focused === 'Full Name', String(focused));
  await page.keyboard.type(typedMore);
  check('…at its end', ((await fullName.innerText()) || '').trim() === `${name}${typedMore}`, await fullName.innerText());
  await page.keyboard.press('Enter');
  check('Enter adds the node', await waitFor(() => dialog.isVisible(), false));
  const shown = page.locator('[data-key$=":full_name"]').filter({ hasText: `${name}${typedMore}` });
  check('…shown in the table', await waitFor(async () => (await shown.count()) === 1, true));
  check('…the cursor on it', await waitFor(() => shown.first().evaluate((cell) => cell.classList.contains('cell-selected')), true));
  check('…and on the server', await waitFor(async () => (await onServer()).some((row) => row.name === `${name}${typedMore}`), true, { tries: 30, stepMs: 1000 }));
});
