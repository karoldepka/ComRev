// Escape in a cell editor with changes asks first (components/DiscardChangesPrompt.tsx): Esc again discards, Enter
// saves, typing goes on editing; without changes Escape just closes the editor.
import { e2e, runStamp, spokenText, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = { id: `__Test_Claude_de${stamp}`, name: `__Test_Claude_de_${stamp}` };

await e2e('discard edit prompt', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const cell = page.locator(`[data-key="cell:${row.id}:full_name"]`).first();
  await cell.waitFor();
  const editor = page.locator('.cell-editor');
  const prompt = page.locator('.discard-changes-prompt');
  // The name, not the class badge beside it.
  const shown = () => spokenText(cell);
  /** Enter on the cell, then wait until its editor has the focus (keys typed before would go elsewhere). */
  const startEditing = async () => {
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('cell-editor'));
  };
  const asked = () => waitFor(async () => prompt.isVisible(), true);

  await cell.click();
  await startEditing();
  await page.keyboard.press('Escape');
  check('no changes: Escape closes the editor at once', await waitFor(async () => (await editor.count()) === 0, true));

  await startEditing();
  await page.keyboard.type(' typed');
  await page.keyboard.press('Escape');
  check('changes: Escape asks first', await asked());
  check('…and the editor stays open, with the changes', (await editor.count()) === 1 && (await editor.innerText()).includes('typed'));
  await page.keyboard.type('X');
  check('typing goes on editing (the question goes away)', (await prompt.count()) === 0 && (await editor.innerText()).includes('typedX'));

  await page.keyboard.press('Escape');
  check('asked again on the next Escape', await asked());
  await page.keyboard.press('Escape');
  check('Esc again discards', await waitFor(async () => (await editor.count()) === 0 && (await shown()) === row.name, true), await shown());

  await startEditing();
  await page.keyboard.type(' kept');
  await page.keyboard.press('Escape');
  check('asked before saving', await asked());
  await page.keyboard.press('Enter');
  check('Enter saves', await waitFor(async () => (await shown()) === `${row.name} kept`, true), await shown());
});
