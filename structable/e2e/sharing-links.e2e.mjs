// What else a link opens: a whiteboard shared for viewing (drawn, but nothing to draw with, and nothing saved) and for
// commenting (what is drawn on it can be chosen and commented on, still nothing drawn), and a table that was deleted (only who may bring it back is told, and brings it back).
import { e2e, newPerson, runStamp, SITE } from './harness.mjs';

const stamp = runStamp();
const table = `__Test_Claude_restored_${stamp}`;
const row = { id: `__Test_Claude_re${stamp}`, name: `__Test_Claude_re_${stamp}` };
const ana = newPerson('ana');
const bob = newPerson('bob');
const SOON = { tries: 60, stepMs: 250 };

const ready = (page) => page.waitForFunction(() => globalThis.__structableSyncClient?.client);
const isShown = (locator) => () => locator.isVisible();
const heading = (page, name) => page.getByRole('heading', { name });
/** Where on screen the middle of what is drawn is now (the view opens as the room for it is): from Excalidraw's own state. */
const middleOfDrawing = (page) => page.evaluate(() => {
  const canvas = document.querySelector('.excalidraw canvas.interactive');
  let fiber = canvas[Object.keys(canvas).find((key) => key.startsWith('__reactFiber$'))];
  while (!fiber.stateNode?.state?.selectedElementIds) fiber = fiber.return;
  const { state: { scrollX, scrollY, zoom, offsetLeft, offsetTop }, scene } = fiber.stateNode;
  const { x, y, width, height } = scene.getNonDeletedElements().find((element) => element.id !== 'board_border');
  return { x: (x + width / 2 + scrollX) * zoom.value + offsetLeft, y: (y + height / 2 + scrollY) * zoom.value + offsetTop, left: (x + scrollX) * zoom.value + offsetLeft };
});

await e2e('boards and deleted tables by link', async ({ check, client, cleanup, waitFor, openAddress, synced }) => {
  // ── A board ──
  const anas = await openAddress('/b', { user: ana });
  await anas.waitForURL(/\/b\/[^/]+/);
  const boardUrl = new URL(anas.url());
  const boardId = decodeURIComponent(boardUrl.pathname.split('/')[2]);
  cleanup(() => client('await c.deleteRow("board", a);', boardId, anas).then(() => synced(anas)));
  await anas.locator('.excalidraw canvas').first().waitFor();
  await anas.waitForTimeout(1000);
  const box = await anas.locator('.excalidraw').first().boundingBox();
  await anas.keyboard.press('r');
  await anas.mouse.move(box.x + 400, box.y + 300);
  await anas.mouse.down();
  await anas.mouse.move(box.x + 600, box.y + 420, { steps: 6 });
  await anas.mouse.up();
  await anas.waitForTimeout(1500);
  await synced(anas);

  const stranger = await openAddress(boardUrl.pathname, { isStranger: true });
  check('a private board: a visitor is asked to sign in', await waitFor(isShown(stranger.locator('.sign-in-screen')), true, SOON));
  const bobs = await openAddress(boardUrl.pathname, { user: bob });
  check('…and someone signed in reads that it is private', await waitFor(isShown(heading(bobs, /This board is private/)), true, SOON));

  await anas.getByRole('button', { name: 'Share this board' }).click();
  const dialog = anas.getByRole('dialog', { name: /^Share / });
  await dialog.getByLabel('Access of anyone with the link').selectOption('view');
  await dialog.getByRole('button', { name: 'Open to anyone with the link' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await synced(anas);
  await stranger.reload({ waitUntil: 'domcontentloaded' });
  check('open to anyone: the visitor sees the board without signing in', await waitFor(isShown(stranger.locator('.excalidraw canvas').first()), true, SOON));
  const drawn = () => client(`const rows = async (table) => (await c.fetchDataRows(table, new URLSearchParams())).data;
    const board = (await rows("board")).find((row) => row.id === a);
    return (await rows("board_item")).filter((item) => board.parent_child.includes(item.id)).length;`, boardId, stranger);
  check('…and opens for Bob, who had only read that it is private', await waitFor(isShown(bobs.locator('.excalidraw canvas').first()), true, SOON));
  check('…with what is drawn on it', await waitFor(drawn, 1, SOON), `${await drawn()} items`);
  check('…marked as view only, with no tools to draw', await waitFor(isShown(stranger.locator('.board-header .access-limited')), true, SOON)
    && (await stranger.locator('.excalidraw .App-toolbar').count()) === 0);
  check('…and saves nothing', (await client('return c.getQueueSummary().length + c.recentlySynced(1000).filter((entry) => entry.sentAt > performance.timeOrigin).length;', null, stranger)) === 0);

  // ── …to comment on ──
  await anas.getByRole('button', { name: 'Share this board' }).click();
  await dialog.getByLabel('Access of anyone with the link').selectOption('comment');
  await dialog.getByRole('button', { name: 'Give anyone with the link more' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await synced(anas);
  const panel = bobs.getByRole('complementary', { name: 'Comments on the board' });
  check('open for commenting: Bob is told how to comment', await waitFor(isShown(panel.getByText('Click something on the board')), true, SOON));
  check('…with no tools to draw still', (await bobs.locator('.excalidraw .App-toolbar').count()) === 0);
  const input = panel.getByPlaceholder(/Add a comment/);
  // Moving the view from the drawing chooses nothing, a click on it does.
  const inside = await middleOfDrawing(bobs);
  await bobs.mouse.move(inside.x, inside.y);
  await bobs.mouse.down();
  await bobs.mouse.move(inside.x + 60, inside.y + 40, { steps: 4 });
  await bobs.mouse.up();
  check('…moving the view chooses nothing', !(await input.isVisible()));
  await bobs.mouse.click(inside.x + 60, inside.y + 40);
  check('…a click on what is drawn shows its comments', await waitFor(isShown(input), true, SOON));
  const said = `__Test_Claude_said_${stamp}`;
  await input.fill(said);
  await input.press('Enter');
  check('…and he comments on it', await waitFor(async () => (await panel.innerText()).includes(said), true, SOON));
  await synced(bobs);
  check('…which the server takes', (await client('return c.getRejectedChanges().length;', null, bobs)) === 0);
  // (With the tools to draw, what has no filling is chosen at its edge.)
  const forAna = await middleOfDrawing(anas);
  await anas.mouse.click(forAna.left, forAna.y);
  check('…and Ana reads it at the object', await waitFor(async () => (await anas.content()).includes(said), true, SOON));
  cleanup(() => client('for (const remark of await c.fetchRemarks()) if (remark.body === a) await c.deleteRemark(remark.id);', said, anas).then(() => synced(anas)));

  // ── A deleted table ──
  await client('await c.createTable({ id: a.t, title: a.t }); await c.createRow(a.t, a.row.id, { full_name: a.row.name }); await c.setNodeGrant("tables", a.t, "email:" + a.bob, { level: "view", shareUpTo: "none" });', { t: table, row, bob: bob.email }, anas);
  cleanup(() => client('await c.deleteRow(a.t, a.id); await c.deleteTable(a.t);', { t: table, id: row.id }, anas).then(() => synced(anas)));
  await synced(anas);
  await bobs.goto(`${SITE}/t/${table}`, { waitUntil: 'domcontentloaded' });
  const cell = (page) => page.locator(`[data-key$="${row.id}:full_name"]`).first();
  check('a table shared with Bob opens for him', await waitFor(isShown(cell(bobs)), true, SOON));
  await client('await c.deleteTable(a);', table, anas);
  await synced(anas);
  await anas.goto(`${SITE}/t/${table}`, { waitUntil: 'domcontentloaded' });
  await ready(anas);
  check('deleted: its owner is told so by its link', await waitFor(isShown(heading(anas, /was deleted/)), true, SOON));
  await bobs.reload({ waitUntil: 'domcontentloaded' });
  check('…others only that there is nothing for them', await waitFor(isShown(heading(bobs, /This table is private/)), true, SOON));
  await anas.getByRole('button', { name: 'Restore the table' }).click();
  check('restored, it is there again with its rows', await waitFor(isShown(cell(anas)), true, SOON));
  await synced(anas);
  check('…and opens for Bob as before', await waitFor(isShown(cell(bobs)), true, SOON));
}, { needsPeople: true });
