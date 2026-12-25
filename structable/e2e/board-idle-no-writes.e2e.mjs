import { e2e, SITE } from './harness.mjs';

/** Changes this page made since it loaded: queued, or already sent. */
const changesSinceLoad = (onPage) => onPage.evaluate(() => {
  const c = globalThis.__structableSyncClient.client;
  const since = performance.timeOrigin;
  return [...c.getQueueSummary(), ...c.recentlySynced().filter((entry) => entry.sentAt > since).map((entry) => entry.change)]
    .map((change) => change.description);
});

const IDLE_MS = 8000;

await e2e('a board opened and left alone saves nothing', async ({ page, check, client, cleanup, openPage, synced }) => {
  await page.goto(`${SITE}/b`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL(/\/b\/[^/]+/, { timeout: 60_000 });
  const boardUrl = page.url();
  const boardId = decodeURIComponent(boardUrl.split('/b/')[1].split(/[?#]/)[0]);
  cleanup(() => client('await c.deleteRow("board", a);', boardId));
  await page.locator('.excalidraw canvas').first().waitFor();
  await page.waitForTimeout(2000);
  const box = await page.locator('.excalidraw').first().boundingBox();
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('r');
    await page.mouse.move(box.x + 300 + i * 220, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 450 + i * 220, box.y + 420, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.press('Escape');
  }
  await page.waitForTimeout(1500);
  await synced();

  const other = await openPage();
  await other.goto(boardUrl, { waitUntil: 'domcontentloaded' });
  await other.locator('.excalidraw canvas').first().waitFor();
  await other.waitForTimeout(IDLE_MS);
  const otherChanges = await changesSinceLoad(other);
  check('another browser opening the board saves nothing', otherChanges.length === 0, JSON.stringify(otherChanges));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.excalidraw canvas').first().waitFor();
  await page.waitForTimeout(IDLE_MS);
  const reloadChanges = await changesSinceLoad(page);
  check('the board reloaded saves nothing', reloadChanges.length === 0, JSON.stringify(reloadChanges));
});
