// The slideshow of nodes (components/tree-table/Slideshow.tsx): opens at the cursor's node, steps with the keys,
// shows only the selected nodes when several are, edits the shown node's name in place (saved to the server),
// pictures (the picture service is answered here, nothing goes out), full screen, and the bottom bar's
// "N / M nodes selected". Unit tests: tree-table/slideshowModel.test.ts, services/slidePictures.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const rows = ['a', 'b', 'c'].map((letter) => ({ id: `__Test_Claude_ss${letter}${stamp}`, name: `__Test_Claude_ss_${letter}_${stamp}` }));
const renamed = `__Test_Claude_ss_renamed_${stamp}`;
const ROW_NUMBER = '__row_num__';
// A 1×1 PNG: the picture service's answer.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

await e2e('slideshow', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  let pictureAsked = '';
  await page.route('https://image.pollinations.ai/**', (route) => {
    pictureAsked = route.request().url();
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  });
  const cell = (row, column = 'full_name') => page.locator(`[data-key="cell:${row.id}:${column}"]`).first();
  await cell(rows[2]).waitFor();
  const show = page.locator('.slideshow');
  const shownName = async () => ((await page.locator('.slideshow .slideshow-name').first().innerText().catch(() => '')) || '').trim();
  const position = async () => (await page.locator('.slideshow-position').innerText()).trim();
  const showing = (name) => waitFor(async () => (await shownName()).includes(name), true);

  await cell(rows[0]).click();
  await page.keyboard.press('Alt+Shift+S');
  check('Alt+Shift+S opens the slideshow at the cursor’s node', await showing(rows[0].name), await shownName());
  await page.keyboard.press('ArrowRight');
  check('→ shows the next node', await showing(rows[1].name), await shownName());
  await page.keyboard.press('ArrowLeft');
  check('← the one before', await showing(rows[0].name), await shownName());

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.classList.contains('slideshow-editor'));
  await page.keyboard.press('Control+A');
  await page.keyboard.type(renamed);
  await page.keyboard.press('Enter');
  check('Enter edits the name in place, Enter saves it', await showing(renamed), await shownName());
  const onServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.find((row) => row.id === a.id)?.full_name ?? null;
  `, { t: TABLE, q: stamp, id: rows[0].id });
  check('…and the new name reaches the server', await waitFor(onServer, renamed, { tries: 20, stepMs: 1000 }), String(await onServer()));
  rows[0].name = renamed;

  await page.keyboard.press('i');
  const picture = page.locator('.slideshow-picture');
  check('I shows a picture made from the name', await waitFor(async () => (await picture.getAttribute('data-shown').catch(() => null)) === 'true', true)
    && decodeURIComponent(pictureAsked).includes(renamed), pictureAsked.slice(0, 120));
  await page.keyboard.press('i');
  check('…and I again takes the pictures away', await waitFor(async () => (await picture.count()) === 0, true));

  await page.keyboard.press('f');
  const fullScreen = () => page.evaluate(() => Boolean(document.fullscreenElement));
  check('F goes full screen', await waitFor(fullScreen, true));
  await page.keyboard.press('f');
  check('…and F again leaves it', await waitFor(fullScreen, false));

  await page.keyboard.press('Escape');
  check('Escape closes the slideshow', await waitFor(async () => (await show.count()) === 0, true));
  check('…with the cursor on the node shown last', await waitFor(async () => (await cell(rows[0]).getAttribute('class'))?.includes('cell-selected') ?? false, true));

  await cell(rows[0], ROW_NUMBER).click();
  await cell(rows[2], ROW_NUMBER).click({ modifiers: ['Control'] });
  const summary = page.locator('.table-note');
  check('the bottom bar says how many of the nodes shown are selected', await waitFor(async () => /2 \/ [\d,]+ nodes selected/.test(await summary.innerText()), true),
    (await summary.innerText()).replace(/\s+/g, ' ').slice(0, 160));
  await page.keyboard.press('Alt+Shift+S');
  // It starts at the cursor's node: the last one clicked, the second of the two.
  check('with several nodes selected, the slideshow shows only them', await waitFor(position, '2 / 2'), await position());
  await page.locator('.slideshow-close').click();
  check('the ✕ closes it', await waitFor(async () => (await show.count()) === 0, true));
});
