// A note on a cell's value, any type (services/valueNote.ts): Alt+N on a yes/no cell, the note typed and saved beside
// the value (`<column>__value_note`, the value unchanged), shown with it, undone with Ctrl+Z, emptied to none; the
// server makes no column of it. Unit tests: services/valueNote.test.ts, sync_model conflict.rs.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const done = `__Test_Claude_done_${stamp}`;
const row = { id: `__Test_Claude_vn${stamp}`, name: `__Test_Claude_vn_${stamp}` };
const NOTE = `because the docs say so ${stamp}`;

await e2e('value notes', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('await c.deleteCustomColumn(a.done);', { done }));
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client(`
    await c.createCustomColumn(a.t, { title: a.done, types: ['boolean'], data_types: ['boolean'] }, a.done);
    await c.createRow(a.t, a.id, { full_name: a.name });
    await c.upsertCellValue(a.id, a.done, true, a.t);
  `, { t: TABLE, done, id: row.id, name: row.name });
  await page.reload();
  const cell = page.locator(`[data-key="cell:${row.id}:${done}"]`).first();
  await cell.waitFor({ timeout: 30_000 });
  const note = cell.locator('.value-note');
  const onServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    const found = read.data.find((each) => each.id === a.id);
    return found ? { value: found[a.done], note: found[a.done + '__value_note'] ?? null } : null;
  `, { t: TABLE, q: stamp, id: row.id, done });
  const noteEditor = page.locator('.cell-editor[aria-label^="Note on the"]');
  const startNote = async () => {
    await page.keyboard.press('Alt+N');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Note on the'));
  };

  await cell.click();
  await startNote();
  check('Alt+N on a yes/no cell opens an editor for the note on its value', (await noteEditor.count()) === 1);
  await page.keyboard.type(NOTE);
  await page.keyboard.press('Enter');
  check('the note shows with the value', await waitFor(async () => ((await note.innerText().catch(() => '')) || '').includes(NOTE), true));
  check('…and the value is still there (checked)', await cell.locator('input[type="checkbox"]').isChecked());
  const saved = await waitFor(async () => JSON.stringify(await onServer()), JSON.stringify({ value: true, note: NOTE }), { tries: 20, stepMs: 1000 });
  check('the server keeps the note beside the value', saved, JSON.stringify(await onServer()));
  const columns = await client('return (await c.fetchCustomColumns(a.t)).map((column) => column.id);', { t: TABLE }).catch((error) => [`(could not read: ${error})`]);
  check('…and makes no column of it', Array.isArray(columns) && !columns.some((id) => String(id).endsWith('__value_note')),
    JSON.stringify(columns).slice(0, 200));

  await page.keyboard.press('Control+Z');
  check('Ctrl+Z takes the note away again', await waitFor(async () => (await note.count()) === 0, true));
  await page.keyboard.press('Control+Y');
  check('Ctrl+Y brings it back', await waitFor(async () => (await note.count()) === 1, true));

  await startNote();
  check('Alt+N again edits the note as it is', (await noteEditor.innerText()).includes(NOTE));
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  check('an emptied note is none', await waitFor(async () => (await note.count()) === 0, true));
  check('…on the server too', await waitFor(async () => (await onServer())?.note ?? null, null, { tries: 20, stepMs: 1000 }));
});
