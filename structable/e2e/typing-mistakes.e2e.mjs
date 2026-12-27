// Every searchable list forgives typing mistakes when nothing fits as typed (docs/search.md, utils/listSearch.ts):
// the actions of a menu, the keyboard shortcuts, the nodes of a picker, and the search of everything, here, in another
// table (whose rows are not loaded on this page), and offline.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
/** Only letters (a word with a digit is never taken for another one), unlike those of a check running at the same time. */
const letters = Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
const [word, otherWord] = [`kwiat${letters}`, `morze${letters}`];
/** The same word with its second and third letters swapped. */
const mistyped = (text) => text.charAt(0) + text.charAt(2) + text.charAt(1) + text.slice(3);
const otherTable = `__Test_Claude_typing_other_${stamp}`;
const row = { id: `__Test_Claude_tm${stamp}`, name: `__Test_Claude_tm ${word} plan` };
const moved = { id: `__Test_Claude_tm2${stamp}`, name: `__Test_Claude_tm moved ${stamp}` };
const elsewhere = { id: `__Test_Claude_tm3${stamp}`, name: `__Test_Claude_tm ${otherWord}` };

await e2e('typing mistakes', async ({ page, check, client, cleanup, waitFor, synced }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.row); await c.deleteRow(a.t, a.moved); await c.deleteRow(a.other, a.elsewhere); await c.deleteTable(a.other);', {
    t: TABLE, other: otherTable, row: row.id, moved: moved.id, elsewhere: elsewhere.id,
  }));
  await client(`
    await c.createRow(a.t, a.row.id, { full_name: a.row.name });
    await c.createRow(a.t, a.moved.id, { full_name: a.moved.name });
    await c.createTable({ id: a.other, title: a.other });
    await c.createRow(a.other, a.elsewhere.id, { full_name: a.elsewhere.name });
  `, { t: TABLE, other: otherTable, row, moved, elsewhere });
  await synced();
  const cellOf = ({ id }) => page.locator(`[data-key="cell:${id}:full_name"]`).first();
  await cellOf(row).waitFor();
  await cellOf(moved).waitFor();
  const note = page.locator('.closest-note');

  // A menu.
  await page.locator('[data-key^="header:full_name:"]').first().click({ button: 'right' });
  const actions = page.getByPlaceholder('Search actions…');
  await actions.fill('filtre');
  check('a menu finds the filter by "filtre"', await waitFor(() => page.locator('.menu-filter input').isVisible(), true));
  check('…and says it is the closest', (await note.innerText()) === 'Nothing matches “filtre”. Closest:', await note.innerText());
  await actions.fill('filter');
  check('typed right, it says nothing of the kind', await waitFor(() => note.count(), 0));
  await actions.fill('zzzzzz');
  check('nothing close: "No action matches"', await waitFor(() => page.getByText(/^No action matches/).isVisible(), true));
  await page.keyboard.press('Escape');

  // The keyboard shortcuts.
  await cellOf(moved).click();
  await page.keyboard.press('Control+/');
  await page.getByPlaceholder('Find a shortcut…').fill('hisotry');
  check('the shortcuts are found too ("hisotry")', await waitFor(async () => (await page.locator('.shortcuts-item dd').allInnerTexts()).some((text) => /history/i.test(text)), true));
  await page.keyboard.press('Escape');

  // A picker of nodes.
  await cellOf(moved).click();
  await page.keyboard.press('Control+Shift+KeyM');
  const picker = page.locator('.item-picker');
  await picker.locator('input[type=search]').fill(mistyped(word));
  check('a picker finds the node by a mistyped name', await waitFor(async () => (await picker.locator('.item-picker-item .item-link-title').allInnerTexts()).join('|'), row.name));
  check('…with the word it was found by marked', (await picker.locator('.search-match').allInnerTexts()).join('|') === word, (await picker.locator('.search-match').allInnerTexts()).join('|'));
  check('…and says it is the closest', await picker.locator('.closest-note').isVisible());
  await page.keyboard.press('Escape');

  // The search of everything: this table.
  const dialog = page.locator('.global-search-dialog');
  const results = dialog.locator('.search-filter-popup-option');
  const openSearch = async (typed) => {
    await page.keyboard.press('Control+Alt+KeyF');
    await dialog.locator('input[type=search]').fill(typed);
  };
  const firstResult = async () => ((await results.count()) > 0 ? results.first().innerText() : '');
  await openSearch(mistyped(word));
  check('the search finds the node by a mistyped name', await waitFor(async () => (await firstResult()).includes(row.name), true, { tries: 60 }), await firstResult());
  check('…says it is the closest', await dialog.locator('.closest-note').isVisible());
  check('…and still offers to make what was typed', await dialog.getByText(`New node “${mistyped(word)}”`).isVisible());
  await page.keyboard.press('Enter');
  check('Enter takes it: the cursor is on it', await waitFor(() => cellOf(row).evaluate((cell) => cell.classList.contains('cell-selected')), true));

  // …offline.
  await page.context().setOffline(true);
  await openSearch(mistyped(word));
  check('offline too', await waitFor(async () => (await firstResult()).includes(row.name), true, { tries: 100 }), await firstResult());
  await page.keyboard.press('Escape');
  await page.context().setOffline(false);

  // …a node that is not among the rows shown (a filter hides it): it is opened.
  await page.locator('[data-key^="header:full_name:"]').first().click({ button: 'right' });
  await page.locator('.menu-filter input').first().fill('moved');
  await page.keyboard.press('Enter');
  check('(a filter hides it)', await waitFor(() => cellOf(row).isVisible(), false, { tries: 60 }));
  await openSearch(mistyped(word));
  check('a node that a filter hides is found', await waitFor(async () => (await firstResult()).includes(row.name), true, { tries: 100 }), await firstResult());
  await page.keyboard.press('Enter');
  check('…and Enter opens it', await waitFor(() => page.url().includes(row.id), true, { tries: 60 }), page.url());

  // …and in all tables: a row that this page has not loaded.
  await openSearch(mistyped(otherWord));
  await dialog.getByRole('radio', { name: 'All tables' }).or(dialog.getByRole('button', { name: 'All tables' })).first().click();
  check('all tables: a node of another table, by its mistyped name', await waitFor(async () => (await firstResult()).includes(elsewhere.name), true, { tries: 100 }), await firstResult());
  await dialog.locator('input[type=search]').press('Enter');
  check('Enter opens it there', await waitFor(() => page.url().includes(encodeURIComponent(otherTable)) || page.url().includes(elsewhere.id), true, { tries: 60 }), page.url());
  check('…and it shows', await waitFor(() => page.getByText(otherWord).first().isVisible(), true, { tries: 60 }));
});
