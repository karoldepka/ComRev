// Styled text (utils/textStyles.ts) is alive: its colours swing (app/globals.css text-style-swing), while nothing is
// laid out again, drawn again or moved by a pixel; in Settings they can stay still. Readable colours all the way:
// services/themeColors.test.ts.
import { atRest, e2e, runStamp, TABLE } from './harness.mjs';
import { differentPictures } from './ink.mjs';

const STYLES = ['positive', 'fancy', 'warning', 'negative'];
const row = `__Test_Claude_ts_${runStamp()}`;
const name = `Plain ${STYLES.map((style) => `<span class="text-${style}">${style} words</span>`).join(' and ')} plain again`;
/** Pictures of each style, apart by a time that never falls into step with the swing (1.6 s there and back). */
const PICTURES = 4;
const PICTURES_APART_MS = 230;
/** The page's work is counted over several short whiles: other checks change the same table meanwhile. */
const WHILES = 5;
const WHILE_MS = 500;

await e2e('text styles', async ({ page, check, client, cleanup }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.row);', { t: TABLE, row }));
  await client('await c.createRow(a.t, a.row, { full_name: a.name });', { t: TABLE, row, name });
  const cell = page.locator(`td[data-row="${row}"][data-col="full_name"]`);
  await cell.locator('.text-negative').waitFor();
  await cell.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  await atRest(page);

  /** Where everything of the row stands, and the next row's cells: any change would be a change of layout. */
  const places = () => cell.evaluate((element) => {
    const parts = [element, ...element.querySelectorAll('*'), ...(element.closest('tr').nextElementSibling?.children ?? [])];
    return JSON.stringify(parts.flatMap((part) => [...part.getClientRects()].map(({ x, y, width, height }) => [x, y, width, height])));
  });
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  const work = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value]));

  /** What a while of looking at the row shows: how many different pictures of each style, and whether anything moved. */
  const watch = async () => {
    const colors = [];
    const seenPlaces = new Set();
    for (const style of STYLES) {
      const clip = await cell.locator(`.text-${style}`).boundingBox();
      const pictures = [];
      for (let taken = 0; taken < PICTURES; taken += 1) {
        seenPlaces.add(await places());
        pictures.push(await page.screenshot({ clip }));
        await page.waitForTimeout(PICTURES_APART_MS);
      }
      colors.push(await differentPictures(page, pictures));
    }
    return { colors, layouts: [...seenPlaces] };
  };
  const shown = ({ colors, layouts }) => `${STYLES.map((style, index) => `${style} ${colors[index]}`).join(', ')} pictures of ${PICTURES}; ${layouts.length} layout`;

  const moving = await watch();
  check('the colours of every style change', moving.colors.every((count) => count > 1), shown(moving));
  check('…and nothing is laid out differently', moving.layouts.length === 1, shown(moving));

  const restyled = [];
  for (let each = 0; each < WHILES; each += 1) {
    const before = await work();
    await page.waitForTimeout(WHILE_MS);
    restyled.push((await work()).RecalcStyleCount - before.RecalcStyleCount);
  }
  // Moved by the page itself it would be once per frame in every while: 30 times or more.
  check('…and the page has no work with it', Math.min(...restyled) < 8, `styles worked out ${restyled.join(', ')} times in ${WHILE_MS} ms each`);

  const choose = async (label) => {
    await page.getByRole('button', { name: 'Table menu', exact: true }).click();
    await page.getByRole('button', { name: /^Settings…/ }).click();
    await page.getByLabel('Colours of styled text', { exact: true }).selectOption({ label });
    await page.keyboard.press('Escape');
    await page.locator('.settings-dialog').waitFor({ state: 'detached' });
    await page.mouse.move(2, 2);
    await atRest(page);
  };
  await choose('Stays still');
  const still = await watch();
  check('Settings, "Stays still": the same picture all the time', still.colors.every((count) => count === 1), shown(still));
  check('…standing where it stood', still.layouts.length === 1 && still.layouts[0] === moving.layouts[0], shown(still));
  await choose('Drifts slowly');
  check('"Drifts slowly": slower than "Vibrates"', await cell.locator('.text-positive').evaluate((element) => {
    const [animation] = element.getAnimations();
    return animation?.effect.getComputedTiming().duration === 6000;
  }));
});
