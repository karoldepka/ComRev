// A yes/no cell toggles on a double-click (double tap) or Enter, never on a single press (a stray tap on a phone);
// quick toggles end on the last one, on screen and on the server, without the older state coming back (an own
// echo older than a change sent since: services/queuedOverlay.ts supersededByOwnChanges, its unit test).
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const done = `__Test_Claude_tg_${stamp}`;
const row = { id: `__Test_Claude_tg${stamp}`, name: `__Test_Claude_tg_${stamp}` };

await e2e('checkbox toggle', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('await c.deleteCustomColumn(a.done);', { done }));
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client(`
    await c.createCustomColumn(a.t, { title: a.done, types: ['boolean'], data_types: ['boolean'] }, a.done);
    await c.createRow(a.t, a.id, { full_name: a.name });
  `, { t: TABLE, done, id: row.id, name: row.name });
  await page.reload();
  const cell = page.locator(`[data-key="cell:${row.id}:${done}"]`).first();
  await cell.waitFor({ timeout: 30_000 });
  const box = cell.locator('input[type="checkbox"]');
  const state = () => box.evaluate((input) => (input.indeterminate ? 'not set' : input.checked ? 'yes' : 'no'));
  const onServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.find((each) => each.id === a.id)?.[a.done] ?? null;
  `, { t: TABLE, q: stamp, id: row.id, done });

  await box.click();
  await page.waitForTimeout(400);
  check('a single click on the checkbox changes nothing', (await state()) === 'not set', await state());
  check('…and selects its cell', (await cell.getAttribute('class'))?.includes('cell-selected') ?? false);
  await box.dblclick();
  check('a double-click toggles it: yes', await waitFor(state, 'yes'), await state());
  await page.keyboard.press('Enter');
  check('Enter toggles it: no', await waitFor(state, 'no'), await state());

  // Five quick toggles from "no": yes, no, yes, no, yes.
  for (let toggle = 0; toggle < 5; toggle++) {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(60);
  }
  const seen = new Set();
  for (let sample = 0; sample < 25; sample++) {
    seen.add(await state());
    await page.waitForTimeout(200);
  }
  check('after quick toggles it shows the last one, and keeps it (no older state coming back)',
    seen.size === 1 && seen.has('yes'), JSON.stringify([...seen]));
  check('…and the server has the last one', await waitFor(onServer, true, { tries: 20, stepMs: 1000 }), String(await onServer()));
});
