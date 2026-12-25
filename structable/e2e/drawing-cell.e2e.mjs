// A drawing in a cell (services/boardCells.ts): Ctrl+Alt+D while editing makes one and opens it; drawn on, the cell
// shows its picture, here and in another browser, and clicking the picture there opens it with what was drawn.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = { id: `__Test_Claude_d${stamp}`, name: `__Test_Claude_drawrow_${stamp}` };
const BOARDS_TABLE = 'board';

/** Polls `read` until it gives something truthy; that, or null after `timeoutMs`. */
const eventually = async (read, timeoutMs) => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) return null;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
};
/** The cell's picture as a data address (its start), '' while there is none. */
const pictureOf = (onPage) => onPage.locator('td .board-cell img.board-cell-picture').first()
  .evaluate((image) => (image.hidden ? '' : image.src.slice(0, 30))).catch(() => '');
const hasPicture = async (onPage) => (await pictureOf(onPage)).startsWith('data:image/svg');
/** Rectangles on the open board (Excalidraw's scene, found through React). */
const rectanglesOn = (onPage) => onPage.evaluate(() => {
  const root = document.querySelector('.board-dialog .excalidraw');
  if (!root) return 0;
  const key = Object.keys(root).find((name) => name.startsWith('__reactFiber'));
  for (let fiber = root[key]; fiber; fiber = fiber.return) {
    const scene = fiber.stateNode?.scene;
    if (scene?.getNonDeletedElements) return scene.getNonDeletedElements().filter((element) => element.type === 'rectangle' && element.id !== 'board_border').length;
  }
  return 0;
});

await e2e('drawing in a cell', async ({ page, check, client, cleanup, openPage, synced }) => {
  let boardId = null;
  cleanup(async () => { if (boardId) await client('await c.deleteRow(a.t, a.id);', { t: BOARDS_TABLE, id: boardId }); });
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  const cell = page.locator('td', { hasText: row.name }).first();
  await cell.waitFor();

  await cell.click({ position: { x: 40, y: 8 } });
  await page.keyboard.press('F2');
  await page.locator('.cell-editor').waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+Alt+KeyD');
  await page.locator('.board-dialog').waitFor({ timeout: 15_000 });
  check('Ctrl+Alt+D opens a new drawing', true);

  await page.locator('.board-dialog .excalidraw canvas').first().waitFor();
  await page.waitForTimeout(1500);
  const box = await page.locator('.board-dialog .board-excalidraw').boundingBox();
  await page.keyboard.press('r');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 180, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  check('Escape on the board deselects, the dialog stays', (await page.locator('.board-dialog').count()) === 1);
  await page.locator('.board-dialog .dialog-close-x').click();
  check('✕ closes it', (await page.locator('.board-dialog').count()) === 0);

  check('the cell shows the drawing’s picture', Boolean(await eventually(() => hasPicture(page), 30_000)), await pictureOf(page));
  boardId = await page.locator('td .board-cell').first().getAttribute('data-board-id');
  check('the drawing is a board', Boolean(boardId), String(boardId));
  if (boardId) await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: BOARDS_TABLE, id: boardId, name: `__Test_Claude_drawing_${stamp}` });
  await synced();

  const other = await openPage();
  await other.locator('td', { hasText: row.name }).first().waitFor();
  check('another browser shows the picture', Boolean(await eventually(() => hasPicture(other), 60_000)));
  await other.locator('td .board-cell').first().click();
  await other.locator('.board-dialog .excalidraw canvas').first().waitFor({ timeout: 30_000 });
  const rectangles = await eventually(() => rectanglesOn(other), 30_000);
  check('clicking it there opens the drawing with the rectangle', rectangles === 1, String(rectangles));
  await other.locator('.board-dialog .board-header').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await other.keyboard.press('Escape');
  await other.keyboard.press('Escape');
  check('Escape closes it', Boolean(await eventually(async () => (await other.locator('.board-dialog').count()) === 0, 5000)));
});
