// The column menu's search finds the filter box too (components/MenuFilter.tsx, data-search-name): typing "filter"
// shows it, Enter puts the cursor in it, and its own Enter keeps only the matching rows.
import { e2e, runStamp, TABLE } from './harness.mjs';

const COLUMN = 'full_name';
const stamp = runStamp();
const row = { id: `__Test_Claude_msf${stamp}`, name: `__Test_Claude_msf_${stamp}` };

await e2e('menu search finds the filter', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await page.locator(`[data-key="cell:${row.id}:${COLUMN}"]`).waitFor();

  await page.locator(`[data-key^="header:${COLUMN}:"]`).first().click({ button: 'right' });
  const search = page.getByPlaceholder('Search actions…');
  await search.fill('filter');
  const box = page.locator('.menu-filter input');
  check('typing "filter" shows the filter box', await box.isVisible());
  check('no "No action matches" line', !(await page.getByText(/^No action matches/).isVisible()));
  await search.fill('keep only');
  check('…found by other words too ("keep only")', await box.isVisible());
  await search.fill('filter');
  await search.press('Enter');
  check('Enter puts the cursor in the filter box', await waitFor(() => box.evaluate((input) => input === document.activeElement), true));

  await page.keyboard.type(`msf_${stamp}`);
  await page.keyboard.press('Enter');
  const rows = page.locator('[data-key^="cell:"][data-key$=":full_name"]');
  check('the filter keeps only the matching row', await waitFor(() => rows.count(), 1, { tries: 60 }));
  cleanup(async () => {
    await page.locator(`[data-key^="header:${COLUMN}:"]`).first().click({ button: 'right' });
    await page.getByRole('button', { name: 'Clear filter' }).click();
  });
});
