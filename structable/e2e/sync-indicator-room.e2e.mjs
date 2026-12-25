// The sync indicator floats over the top bar's right end: the bar keeps room for it as wide as it is (its words when
// offline), so it covers nothing of the bar (components/SyncIndicator.tsx useReservedRoom, .table-toolbar).
import { e2e } from './harness.mjs';

/** Toolbar parts the indicator covers (their labels): none, when the bar keeps room for it. */
const covered = (page) => page.evaluate(() => {
  const indicator = document.querySelector('.sync-indicator')?.getBoundingClientRect();
  if (!indicator) return ['no indicator'];
  const overlaps = (box) => box.width > 0 && box.height > 0 && box.left < indicator.right && box.right > indicator.left
    && box.top < indicator.bottom && box.bottom > indicator.top;
  return [...document.querySelectorAll('.table-toolbar button, .table-toolbar input, .table-toolbar [contenteditable], .table-toolbar .table-bar-slot > *')]
    .filter((part) => overlaps(part.getBoundingClientRect()))
    .map((part) => part.getAttribute('aria-label') || part.textContent?.trim().slice(0, 30) || part.tagName);
});

await e2e('sync indicator room', async ({ page, check, waitFor }) => {
  await page.locator('.table-toolbar').first().waitFor();
  check('online, the indicator covers nothing of the top bar', (await covered(page)).length === 0, await covered(page));

  await page.context().setOffline(true);
  const label = page.locator('.sync-indicator .sync-label');
  check('offline, it says so in words', await waitFor(async () => (await label.count()) > 0 && /Offline/.test(await label.innerText()), true));
  // The bar's room grows with it (an animation of 0.4 s).
  check('…and still covers nothing of the top bar', await waitFor(async () => (await covered(page)).length === 0, true), await covered(page));
  await page.context().setOffline(false);
});
