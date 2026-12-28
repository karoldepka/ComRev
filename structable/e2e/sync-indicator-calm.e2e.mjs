// The sync status is calm and honest (components/SyncIndicator.tsx): a quick save only has the check fade for a moment
// (never "synced" while a change waits); a slow one shows how many wait after a second. In a slideshow's focus it is
// away, unless a change was refused.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = { id: `__Test_Claude_calm${stamp}`, name: `__Test_Claude_calm_${stamp}` };
const SENDING = '**/structable.Sync/ApplyOps';

await e2e('sync indicator calm', async ({ page, check, client, cleanup, waitFor, synced }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.id); for (const refused of c.getRejectedChanges()) await c.discardRejected(refused.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.row.id, { full_name: a.row.name });', { t: TABLE, row });
  await synced();
  const status = page.locator('.sync-indicator');
  const checkShown = () => status.evaluate((element) => element.querySelector('.sync-check')?.getAttribute('opacity') === '1');
  const countShown = () => status.evaluate((element) => element.querySelector('.sync-count')?.textContent ?? '');
  await page.waitForFunction(() => document.querySelector('.sync-indicator .sync-check')?.getAttribute('opacity') === '1');

  /** What the status showed from now on, each look once: its words, whether the check is there, the count drawn. */
  const watchLooks = () => status.evaluate((element) => {
    const look = () => `${element.getAttribute('aria-label')} | check ${element.querySelector('.sync-check')?.getAttribute('opacity') ?? 'gone'} | count ${element.querySelector('.sync-count')?.textContent ?? 'none'} | ${element.offsetWidth}px`;
    globalThis.__looks = [look()];
    globalThis.__watching?.disconnect();
    globalThis.__watching = new MutationObserver(() => { if (globalThis.__looks.at(-1) !== look()) globalThis.__looks.push(look()); });
    globalThis.__watching.observe(element, { attributes: true, childList: true, subtree: true, characterData: true });
  });
  const looks = () => page.evaluate(() => globalThis.__looks);
  const edit = (value) => client('await c.upsertCellValue(a.id, "full_name", a.value, a.t);', { t: TABLE, id: row.id, value });

  let delayMs = 200;
  await page.route(SENDING, async (route) => { await new Promise((resolve) => { setTimeout(resolve, delayMs); }); await route.continue(); });
  await watchLooks();
  for (const number of [1, 2, 3]) {
    await edit(`${row.name} ${number}`);
    await synced();
  }
  const quick = await looks();
  check('quick saves draw no count and change no width', quick.every((look) => look.includes('count none')) && new Set(quick.map((look) => look.split(' | ')[3])).size === 1, JSON.stringify(quick));
  check('…but the check is not there while a change waits', quick.some((look) => look.startsWith('1 change pending | check 0')) && !quick.some((look) => /pending \| check 1/.test(look)), JSON.stringify(quick));
  check('…and back afterwards', await waitFor(checkShown, true));

  delayMs = 2_500;
  await watchLooks();
  // Resolves only when the server has it.
  const saved = edit(`${row.name} slow`);
  check('a slow save shows how many wait', await waitFor(countShown, '1', { tries: 30, stepMs: 100 }), JSON.stringify(await looks()));
  await saved;
  check('…until it is there', await waitFor(checkShown, true), JSON.stringify(await looks()));
  await page.unroute(SENDING);

  await page.locator(`[data-key="cell:${row.id}:full_name"]`).click();
  await page.keyboard.press('Alt+Shift+KeyS');
  await page.locator('.slideshow').waitFor();
  await page.keyboard.press('h');
  check('in a slideshow’s focus the status is away', await waitFor(() => status.isHidden(), true));
  await client('await c.upsertCellValue(a.nowhere, "full_name", "lost?", a.t);', { t: TABLE, nowhere: `__Test_Claude_nowhere_${stamp}` });
  check('…but a refused change shows there', await waitFor(() => status.isVisible(), true) && /refused/.test(await status.getAttribute('aria-label')), await status.getAttribute('aria-label'));
});
