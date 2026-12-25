// Value cells like a spreadsheet's (components/tree-table/useValueCells.ts): Ctrl+; puts today's date in,
// Ctrl+D fills it down, Backspace clears, Alt+R fills right, and Ctrl+R is left to the browser (reload).
import { e2e, runStamp, TABLE } from './harness.mjs';

const DATE_COLUMN = 'when_happened';
const stamp = runStamp();
const rows = ['a', 'b', 'c'].map((letter) => ({ id: `__Test_Claude_vc${letter}${stamp}`, name: `__Test_Claude_vc_${letter}_${stamp}` }));

await e2e('value cells', async ({ page, check, client, cleanup }) => {
  const dateCell = (row) => page.locator(`[data-key="cell:${row.id}:${DATE_COLUMN}"]`).first();
  const dateText = async (row) => (await dateCell(row).innerText()).trim();

  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  for (const row of rows) await dateCell(row).waitFor();

  await dateCell(rows[0]).click();
  await page.keyboard.press('Control+Semicolon');
  await page.waitForTimeout(500);
  const today = await dateText(rows[0]);
  check('Ctrl+; puts today’s date in', today.length > 0, JSON.stringify(today));

  await dateCell(rows[2]).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Control+KeyD');
  await page.waitForTimeout(500);
  const filled = [await dateText(rows[1]), await dateText(rows[2])];
  check('Ctrl+D fills it down', filled.every((text) => text === today), JSON.stringify(filled));

  await dateCell(rows[1]).click();
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(500);
  check('Backspace clears a value cell', (await dateText(rows[1])) === '', JSON.stringify(await dateText(rows[1])));

  // One cell has nothing to its left to fill from: the toast saying so shows the command ran.
  await dateCell(rows[0]).click();
  await page.keyboard.press('Alt+KeyR');
  const toast = await page.locator('[data-sonner-toast]', { hasText: 'leftmost' }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
  check('Alt+R is fill right', toast);

  const reloadPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('Ctrl+R is left to the browser (reload)', !reloadPrevented);
});
