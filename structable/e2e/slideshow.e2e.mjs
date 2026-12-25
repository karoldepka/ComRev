// The slideshow of nodes (components/tree-table/Slideshow.tsx): opens at the cursor's node, steps with the keys,
// shows only the selected nodes when several are, edits the shown node's name in place (saved to the server),
// pictures (the picture service is answered here, nothing goes out), full screen, and the bottom bar's
// "N / M nodes selected", the path above a child's name (its ancestors, not itself, each name whole), toggled by B and by
// "Name only" (N); a name in a text style gives the slide no scrollbar, and its box as much room above the words as
// below; focus (H: no controls, no sync status; Esc or a tap brings them back); the address follows the slide
// (?slide=), opens it (inside a zoom too, the zoomed node in the path) and Back closes it; the tab's title says that a
// slideshow is open.
// Unit tests: tree-table/slideshowModel.test.ts, services/slidePictures.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';
import { roomAroundText, roomText } from './ink.mjs';

const stamp = runStamp();
const rows = ['a', 'b', 'c'].map((letter) => ({ id: `__Test_Claude_ss${letter}${stamp}`, name: `__Test_Claude_ss_${letter}_${stamp}` }));
// The second name long: the path above its child's slide shows it whole.
rows[1].name += ' with a long name, which the path above a slide shows whole and never cuts short';
// The third name ends in a text style (utils/textStyles.ts): its box must not give the slide a scrollbar.
const styledName = (row) => (row === rows[2] ? `${row.name} <span class="text-positive">FOCUS</span>` : row.name);
const renamed = `__Test_Claude_ss_renamed_${stamp}`;
// A child of the second node: its slide comes after its parent's, with the parent's name above its own.
const child = { id: `__Test_Claude_ssd${stamp}`, name: `__Test_Claude_ss_d_${stamp}` };
const ROW_NUMBER = '__row_num__';
// A 1×1 PNG: the picture service's answer.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

await e2e('slideshow', async ({ page, check, client, cleanup, waitFor }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [child, ...rows].map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: styledName(row) });
  await client(`
    await c.createRow(a.t, a.id, { full_name: a.name });
    await c.placeRelationItem(a.t, a.parent, 'parent_child', a.id, '', '');
  `, { t: TABLE, id: child.id, name: child.name, parent: rows[1].id });
  let pictureAsked = '';
  await page.route('https://image.pollinations.ai/**', (route) => {
    pictureAsked = route.request().url();
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  });
  const cell = (row, column = 'full_name') => page.locator(`[data-key="cell:${row.id}:${column}"]`).first();
  // The child placed through the client (not the table) shows under its parent once the page reads the table again.
  await page.reload();
  await cell(rows[2]).waitFor();
  const show = page.locator('.slideshow');
  const shownName = async () => ((await page.locator('.slideshow .slideshow-name').first().innerText().catch(() => '')) || '').trim();
  const position = async () => (await page.locator('.slideshow-position').innerText()).trim();
  const showing = (name) => waitFor(async () => (await shownName()).includes(name), true);
  const title = () => page.title();
  const tableTitle = await title();

  await cell(rows[0]).click();
  await page.keyboard.press('Alt+Shift+S');
  check('Alt+Shift+S opens the slideshow at the cursor’s node', await showing(rows[0].name), await shownName());
  check('…and the tab’s title says so', await waitFor(title, tableTitle.replace(' — ', ' - Slideshow — ')), `${tableTitle} → ${await title()}`);
  await page.keyboard.press('ArrowRight');
  check('→ shows the next node', await showing(rows[1].name), await shownName());
  const slideInAddress = () => new URL(page.url()).searchParams.get('slide');
  check('…and the address names it (?slide=)', await waitFor(slideInAddress, rows[1].id), String(slideInAddress()));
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

  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  check('a child’s slide follows its parent’s', await showing(child.name), await shownName());
  const path = page.locator('.slideshow .slideshow-path');
  // None shown: '' at once (innerText would wait for one).
  const pathText = async () => ((await path.count()) ? (await path.first().innerText()).trim() : '');
  check('…with the path above its name: its parent, not itself',
    await waitFor(async () => (await pathText()).includes(rows[1].name), true) && !(await pathText()).includes(child.name), await pathText());
  const cutShort = () => page.locator('.slideshow .slideshow-path .item-link-title').evaluateAll((titles) => titles
    .filter((title) => title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1)
    .map((title) => `${title.textContent?.slice(0, 40)}: ${title.scrollWidth}x${title.scrollHeight} in ${title.clientWidth}x${title.clientHeight}`));
  check('…every name in it whole, none cut short', await waitFor(async () => (await cutShort()).length, 0), (await cutShort()).join('; '));
  await page.keyboard.press('b');
  check('B hides the path', await waitFor(async () => (await path.count()) === 0, true));
  await page.keyboard.press('b');
  check('…and B again shows it', await waitFor(async () => (await path.count()) === 1, true));
  const nameOnly = page.getByRole('button', { name: 'Name only' });
  await page.keyboard.press('n');
  check('N shows only the name: no path, no other cells',
    await waitFor(async () => (await nameOnly.getAttribute('aria-pressed')) === 'true' && (await path.count()) === 0
      && (await page.locator('.slideshow .slideshow-fields').count()) === 0, true));
  await nameOnly.click();
  check('…and "Name only" again brings the path back', await waitFor(async () => (await path.count()) === 1, true));

  const controls = page.locator('.slideshow-controls');
  await page.keyboard.press('h');
  check('H (focus) shows only the slide: no controls', await waitFor(async () => (await controls.count()) === 0, true)
    && (await page.locator('.slideshow-close, .slideshow-side').count()) === 0);
  // Nothing drawn over the slide (a hint for screen readers only takes no room).
  const drawnBesideSlide = () => show.evaluate((element) => [...element.children]
    .filter((child) => !child.matches('.slideshow-stage, .slideshow-picture'))
    .filter((child) => { const box = child.getBoundingClientRect(); return box.width > 1 && box.height > 1; })
    .map((child) => `${child.tagName}.${child.className}: ${child.textContent?.slice(0, 40)}`));
  check('…nothing else drawn, no hint either', await waitFor(async () => (await drawnBesideSlide()).length, 0), (await drawnBesideSlide()).join('; '));
  const syncStatus = page.locator('.sync-indicator');
  check('…and no sync status', await waitFor(() => syncStatus.isHidden(), true));
  await page.keyboard.press('Escape');
  check('…Esc brings the controls back, the slideshow still open', await waitFor(async () => (await controls.count()) === 1, true) && (await show.count()) === 1);
  check('…and the sync status', await waitFor(() => syncStatus.isVisible(), true));
  await page.keyboard.press('h');
  await page.locator('.slideshow .slideshow-name').first().click();
  check('…and so does a tap on the slide', await waitFor(async () => (await controls.count()) === 1, true));
  // The Focus button goes with the controls: the keys must stay with the slideshow.
  await controls.getByRole('button', { name: 'Focus' }).click();
  await page.keyboard.press('Escape');
  check('after the Focus button, Esc brings the controls back too', await waitFor(async () => (await controls.count()) === 1, true) && (await show.count()) === 1);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await showing(rows[0].name);

  await page.keyboard.press('Escape');
  check('Escape closes the slideshow', await waitFor(async () => (await show.count()) === 0, true));
  check('…and the tab’s title is the table’s again', await waitFor(title, tableTitle), await title());
  check('…with the cursor on the node shown last', await waitFor(async () => (await cell(rows[0]).getAttribute('class'))?.includes('cell-selected') ?? false, true));

  await cell(rows[0], ROW_NUMBER).click();
  await cell(rows[2], ROW_NUMBER).click({ modifiers: ['Control'] });
  const summary = page.locator('.table-note');
  check('the bottom bar says how many of the nodes shown are selected', await waitFor(async () => /2 \/ [\d,]+ nodes selected/.test(await summary.innerText()), true),
    (await summary.innerText()).replace(/\s+/g, ' ').slice(0, 160));
  await page.keyboard.press('Alt+Shift+S');
  // It starts at the cursor's node: the last one clicked, the second of the two.
  check('with several nodes selected, the slideshow shows only them', await waitFor(position, '2 / 2'), await position());
  await showing(rows[2].name);
  await page.keyboard.press('n');
  const stageScroll = () => page.locator('.slideshow-stage').evaluate((stage) => `${stage.scrollHeight}/${stage.clientHeight}`);
  const styledShown = (await page.locator('.slideshow .slideshow-name .text-positive').count()) === 1;
  check('a name in a text style, shown alone, gives the slide no scrollbar',
    styledShown && await waitFor(async () => { const [scroll, client] = (await stageScroll()).split('/').map(Number); return scroll <= client; }, true),
    `styled shown: ${styledShown}, scroll/client height: ${await stageScroll()}`);
  const styledRoom = await roomAroundText(page.locator('.slideshow .slideshow-name .text-positive'));
  check('…and its box has as much room above the words as below', Math.abs(styledRoom.above - styledRoom.below) <= 1, roomText(styledRoom));
  await page.keyboard.press('n');
  await page.locator('.slideshow-close').click();
  check('the ✕ closes it', await waitFor(async () => (await show.count()) === 0, true));

  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/t/${TABLE}/${rows[1].id}?slide=${child.id}`);
  check('an address with ?slide= opens the slideshow at its node (here inside a zoom)', await showing(child.name), await shownName());
  check('…with the zoomed node in the path', await waitFor(async () => (await pathText()).includes(rows[1].name), true), await pathText());
  await page.keyboard.press('Escape');
  check('closing takes the slide out of the address', await waitFor(async () => slideInAddress() === null && (await show.count()) === 0, true), page.url());
  await page.keyboard.press('Alt+Shift+S');
  await showing(child.name);
  await page.goBack();
  check('Back closes a slideshow opened here', await waitFor(async () => (await show.count()) === 0, true), page.url());
});
