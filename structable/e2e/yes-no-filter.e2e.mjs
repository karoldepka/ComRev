// The filter of a yes/no column (tree-table/ColumnFilterSection.tsx): its answers (yes, no, not set) are switches, and
// the words of the notes kept with the values filter too; both follow at once behind the open menu, and offline. The
// line under the rows (tree-table/LeftOutRows.tsx) says how many rows the filters leave out, and names the one a link
// points to; a zoomed view filters too, its matches in their places. Unit tests: utils/columnFilters.test.ts,
// services/localRowQuery.test.ts, services/leftOutRows.test.ts; the server's: backend_rs/src/store/tests_filters.rs.
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const TITLE = `Persists ${stamp}`;
const done = `__Test_Claude_yn_${stamp}`;
const node = (letter, value, note) => ({ id: `__Test_Claude_yn${letter}${stamp}`, name: `__Test_Claude_yn_${letter}_${stamp}`, value, note });
const yes = node('yes', true, `the <b>do</b>cs say so ${stamp}`);
const no = node('no', false, 'asked in March, not yet');
const notSet = node('unset', null, null);
const noteOnly = node('note', null, 'ask the docs team');
// A tree to zoom into: a "no" with a "yes" under it, and one more "no".
const parent = node('parent', null, null);
const leading = node('leading', false, null);
const deepYes = node('deep', true, null);
const other = node('other', false, null);
const all = [yes, no, notSet, noteOnly, parent, leading, deepYes, other];

await e2e('yes/no filter', async ({ page, check, client, cleanup, waitFor, openPage }) => {
  cleanup(() => client('await c.deleteCustomColumn(a.done);', { done }));
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: all.map((each) => each.id) }));
  await client(`
    await c.createCustomColumn(a.t, { title: a.title, types: ['boolean'], data_types: ['boolean'] }, a.done);
    for (const each of a.all) {
      await c.createRow(a.t, each.id, { full_name: each.name });
      if (each.value !== null) await c.upsertCellValue(each.id, a.done, each.value, a.t);
      if (each.note) await c.upsertCellValue(each.id, a.done + '__value_note', each.note, a.t);
    }
    for (const [parent, child] of a.tree) await c.placeRelationItem(a.t, parent, 'parent_child', child, '', '');
    while (c.queueLength > 0) await new Promise((resolve) => setTimeout(resolve, 100));
  `, { t: TABLE, title: TITLE, done, all, tree: [[parent.id, other.id], [parent.id, leading.id], [leading.id, deepYes.id]] });
  await page.reload();
  await page.locator(`[data-key="cell:${yes.id}:${done}"]`).first().waitFor();

  /** Which of this run's rows are on screen, by their letters. */
  const shownOn = (onPage) => onPage.evaluate((ids) => {
    const seen = new Set([...document.querySelectorAll('td[data-row]')].map((cell) => cell.getAttribute('data-row')));
    return ids.filter(([id]) => seen.has(id)).map(([, name]) => name.split('_yn_')[1].split('_')[0]).sort().join(' ');
  }, all.map((each) => [each.id, each.name]));
  const shown = () => shownOn(page);
  const openMenu = (onPage = page) => onPage.locator(`[data-key^="header:${done}:"]`).first().click({ button: 'right' });
  const answer = (name, onPage = page) => onPage.getByRole('menuitemcheckbox', { name, exact: true });
  const answers = async () => (await Promise.all(['Yes', 'No', 'Not set'].map(async (name) => ((await answer(name).getAttribute('aria-checked')) === 'true' ? name : '')))).filter(Boolean).join(', ');
  const chips = async (onPage = page) => (await onPage.locator('.filter-chip > span').allInnerTexts()).join(' | ');
  const line = async (onPage = page) => (await onPage.locator('.left-out-rows').innerText({ timeout: 1000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
  const everyone = await shown();

  await openMenu();
  check('the column’s menu offers its three answers, none chosen', await answer('Not set').isVisible() && (await answers()) === '', await answers());
  check('no line about left-out rows without a filter', (await line()) === '');
  await answer('Yes').click();
  check('"Yes" keeps the rows with a yes', await waitFor(shown, 'deep yes'), await shown());
  check('…while the menu stays open, the answer switched on', (await answers()) === 'Yes', await answers());
  check('…and the filter is named below', (await chips()) === `${TITLE} = yes`, await chips());
  await answer('Not set').click();
  check('"Not set" adds the rows nobody answered yet', await waitFor(shown, 'deep note parent unset yes'), await shown());
  check('…and the filter says so', (await chips()) === `${TITLE} = yes or not set`, await chips());

  const note = page.getByRole('textbox', { name: 'Note contains' });
  await note.click();
  await page.keyboard.type('DOCS');
  check('"Note contains": the notes’ words as read, in any case, with the answers', await waitFor(shown, 'note yes'), await shown());
  await answer('Yes').click();
  check('…without "Yes": the note on an unanswered cell', await waitFor(shown, 'note'), await shown());
  check('…both filters are named below', (await chips()) === `${TITLE} = not set | Note on ${TITLE} contains “DOCS”`, await chips());
  await note.click();
  await page.keyboard.press('Escape');
  check('Escape empties the box, and its filter goes', await waitFor(shown, 'note parent unset'), `${await shown()}; box “${await note.inputValue()}”`);
  check('…the menu still open', await note.isVisible());
  await page.keyboard.press('Escape');
  check('…once more closes it', await waitFor(() => note.count(), 0));

  const rowCount = await client('return (await c.fetchDataRows(a.t, new URLSearchParams({ per_page: 1 }))).total;', { t: TABLE });
  const leftOut = `${rowCount - 3} of ${rowCount} rows are left out by the filter ${TITLE} = not set. Show all ${rowCount} rows`;
  check('the line under the rows says how many are left out, and by what', await waitFor(line, leftOut), await line());
  await page.getByRole('button', { name: `Show all ${rowCount} rows` }).click();
  check('…and brings them all back', await waitFor(shown, everyone) && (await chips()) === '', `${await shown()}; ${await chips()}`);
  check('…then it goes', await waitFor(line, ''), await line());

  // Someone else opens a link copied from a filtered view, to a row that the filter leaves out.
  const visitor = await openPage();
  await visitor.goto(`${SITE}/t/${TABLE}?filter.${done}=true#${no.id}--full_name`, { waitUntil: 'domcontentloaded' });
  await visitor.locator(`[data-row="${yes.id}"]`).first().waitFor();
  const linked = `${rowCount - 2} of ${rowCount} rows are left out by the filter ${TITLE} = yes, among them ${no.name}, which the link points to. Show all ${rowCount} rows`;
  check('a link to a left-out row: the line names it', await waitFor(() => line(visitor), linked), await line(visitor));
  await visitor.getByRole('button', { name: `Show all ${rowCount} rows` }).click();
  const linkedCell = visitor.locator(`[data-key="cell:${no.id}:full_name"]`).first();
  check('…and showing all rows takes the visitor to it', await waitFor(async () => (await linkedCell.getAttribute('class').catch(() => ''))?.includes('cell-selected') ?? false, true));
  await visitor.context().close();

  // Zoomed into a node: its nodes that match, in their places.
  await page.goto(`${SITE}/t/${TABLE}/${parent.id}?filter.${done}=true`, { waitUntil: 'domcontentloaded' });
  check('a zoomed view filters too: the match, and the node that leads to it', await waitFor(shown, 'deep leading'), await shown());
  const isMuted = (id) => page.locator(`tr:has(td[data-row="${id}"])`).first().evaluate((tr) => tr.classList.contains('row-leading'));
  check('…which is muted, the match not', await isMuted(leading.id) && !(await isMuted(deepYes.id)));
  check('…and the line counts the nodes under it only', await waitFor(line, `2 of 3 rows are left out by the filter ${TITLE} = yes. Show all 3 rows`), await line());

  // Offline: the device filters its own rows.
  await page.getByRole('button', { name: 'Show all 3 rows' }).click();
  await waitFor(shown, 'deep leading other');
  await page.context().setOffline(true);
  await openMenu();
  await answer('No').click();
  check('offline it filters just the same', await waitFor(shown, 'leading other'), await shown());
  await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Clear filter' }).click();
  check('"Clear filter" in the menu removes it', await waitFor(shown, 'deep leading other'), await shown());
});
