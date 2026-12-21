// On a phone the cell editor floats over everything (components/tree-table/cellEditorPlacement.ts, floatOverCell):
// on <body>, over its cell, never under a toolbar or the + button, never cut off by the table's scrolling.
// Unit tests of where it goes: components/tree-table/cellEditorPlacement.test.ts.
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const rows = Array.from({ length: 14 }, (_, index) => ({ id: `__Test_Claude_mo${index}x${stamp}`, name: `__Test_Claude_mobile ${index} with a longer name ${stamp}` }));

await e2e('mobile cell editor', async ({ page, check, client, cleanup }) => {
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });

  const phone = await page.context().browser().newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  cleanup(() => phone.close());
  await phone.addInitScript(() => { try { localStorage.setItem('structable.skipSignIn', '1'); } catch { /* signs in anyway */ } });
  const mobile = await phone.newPage();
  await mobile.goto(`${SITE}/t/${TABLE}`, { waitUntil: 'domcontentloaded' });
  const last = mobile.locator(`[data-key="cell:${rows.at(-1).id}:full_name"]`).first();
  await last.waitFor();
  check('the footer counts the rows made elsewhere', /\b1[4-9]\d* rows|\b\d{2,} rows/.test(await mobile.locator('.table-note-count').innerText()),
    await mobile.locator('.table-note-count').innerText());

  await last.scrollIntoViewIfNeeded();
  await last.dblclick();
  const editor = mobile.locator('.cell-editor');
  await editor.waitFor();
  await mobile.waitForTimeout(300);
  const placed = await mobile.evaluate(() => {
    const element = document.querySelector('.cell-editor');
    const box = element.getBoundingClientRect();
    const bar = document.querySelector('.outliner-toolbar')?.getBoundingClientRect();
    const middle = document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 20));
    return {
      floating: element.classList.contains('cell-editor-floating') && element.parentElement === document.body,
      inSight: box.top >= 0 && box.bottom <= (bar && bar.height > 0 ? bar.top : window.innerHeight) + 1,
      onTop: element.contains(middle),
      box: [Math.round(box.top), Math.round(box.bottom)], barTop: bar && Math.round(bar.top),
    };
  });
  check('the editor floats on the page, over everything', placed.floating, JSON.stringify(placed));
  check('the editor is wholly in sight, above the bottom toolbar', placed.inSight, JSON.stringify(placed));
  check('nothing covers the editor', placed.onTop, JSON.stringify(placed));
  check('the editor holds the cell’s text', (await editor.innerText()).includes(rows.at(-1).name));
  await mobile.keyboard.type(' edited');
  await mobile.keyboard.press('Enter');
  await mobile.waitForTimeout(500);
  check('Enter saves the edit from the floating editor', (await last.innerText()).includes(`${rows.at(-1).name} edited`), await last.innerText());
});
