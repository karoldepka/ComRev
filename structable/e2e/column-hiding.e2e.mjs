// Hiding columns (components/tree-table/useColumnVisibility.ts): Ctrl+Alt+0 hides the cursor's column (it folds
// away), Ctrl+Z shows it again.
import { e2e, runStamp, TABLE } from './harness.mjs';

const COLUMN = 'when_created';
const stamp = runStamp();
const row = { id: `__Test_Claude_cv${stamp}`, name: `__Test_Claude_cv_${stamp}` };

await e2e('column hiding', async ({ page, check, client, cleanup }) => {
  const cell = page.locator(`[data-key="cell:${row.id}:${COLUMN}"]`);
  // Hidden-column prefs are this device's, sent to the server: never leave the column hidden.
  cleanup(async () => {
    if ((await cell.count()) === 0) await client('c.removeHiddenColumn(a);', COLUMN);
  });
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await cell.waitFor();

  await cell.click();
  await page.keyboard.press('Control+Alt+Digit0');
  await page.waitForTimeout(900);
  check('Ctrl+Alt+0 hides the column', (await cell.count()) === 0);
  await page.keyboard.press('Control+KeyZ');
  await page.waitForTimeout(600);
  check('Ctrl+Z shows it again', (await cell.count()) === 1);
});
