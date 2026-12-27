// "Rows per page" of a sorted view (services/pagedRows.ts): "(All)" shows every row on one page, read from the server
// in pages of its own size, also after a reload; back to 50 it shows pages again. It needs a table with more rows than
// the server gives at once: made on the tests' backend by the first run and kept there.
// Unit tests: services/pagedRows.test.ts.
import { BACKEND, e2e, SITE } from './harness.mjs';

const BIG_TABLE = '__Test_Claude_450_rows';
const ROW_COUNT = 450;

await e2e('rows per page', async ({ page, check, client, synced, waitFor }) => {
  if (!BACKEND) {
    console.log('(skipped: it would make a big table among the real data)');
    return;
  }

  const makeMissingRows = async () => {
    const missing = await client(`
      if (!(await c.fetchTables()).some((table) => table.id === a.table)) await c.createTable({ id: a.table, title: a.table });
      const there = new Set();
      for (let number = 1; ; number += 1) {
        const { data } = await c.fetchDataRows(a.table, new URLSearchParams({ page: number, per_page: 200 }));
        data.forEach((row) => there.add(row.id));
        if (data.length < 200) break;
      }
      return Array.from({ length: a.count }, (_, index) => String(index + 1).padStart(3, '0')).filter((number) => !there.has(a.table + '_' + number));
    `, { table: BIG_TABLE, count: ROW_COUNT });
    if (missing.length === 0) return;
    await synced();
    // As an import: all in one request.
    const rows = missing.map((number) => ({ id: `${BIG_TABLE}_${number}`, full_name: `__Test_Claude_rpp_${number}` }));
    const answer = await fetch(`${BACKEND}/tables/${BIG_TABLE}/rows/batch-upsert`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rows }),
    });
    if (!answer.ok) throw new Error(`the rows could not be made: ${answer.status} ${await answer.text()}`);
    console.log(`(made ${missing.length} rows of ${BIG_TABLE})`);
  };
  await makeMissingRows();
  await page.goto(`${SITE}/t/${BIG_TABLE}`, { waitUntil: 'domcontentloaded' });

  const shownRows = () => page.evaluate(() => new Set([...document.querySelectorAll('td[data-row]')].map((cell) => cell.getAttribute('data-row'))).size);
  const footer = async () => (await page.locator('.table-note-count').innerText()).replace(/\s+/g, ' ').trim();
  const rowsPerPage = page.getByLabel('Rows per page', { exact: true });
  /** The setting's place: Actions > View settings. */
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'View settings' }).click();
    await rowsPerPage.waitFor();
  };
  const closeSettings = async () => {
    for (let open = 0; open < 2; open += 1) await page.keyboard.press('Escape');
    await rowsPerPage.waitFor({ state: 'detached' });
  };
  const choose = async (option) => {
    await openSettings();
    await rowsPerPage.selectOption(option);
    await closeSettings();
  };
  const shows = async (name, rowCount, pages) => {
    const ok = await waitFor(shownRows, rowCount) && await waitFor(footer, `${ROW_COUNT} rows — page 1 of ${pages}`);
    check(name, ok, `${await shownRows()} rows; ${await footer()}`);
  };

  // In the order made by hand every row shows; sorted, the view has pages.
  await page.locator('[data-key^="header:full_name:"]').first().click({ button: 'right' });
  await page.getByPlaceholder('Search actions…').fill('ascending');
  await page.getByRole('button', { name: 'Ascending', exact: true }).click();
  await choose('50');
  await shows('50 rows per page: 9 pages', 50, 9);

  await choose({ label: '(All)' });
  await shows('"(All)": every row on one page', ROW_COUNT, 1);
  const names = await page.locator('td[data-row][data-col="full_name"]').allInnerTexts();
  const numbers = names.map((name) => name.match(/rpp_(\d{3})/)?.[1]).filter(Boolean);
  check('…each once, in order', numbers.length === ROW_COUNT && numbers.every((number, index) => Number(number) === index + 1), `${numbers.length} names`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await shows('…also after a reload', ROW_COUNT, 1);
  await openSettings();
  check('…and the choice says "(All)"', (await rowsPerPage.evaluate((select) => select.selectedOptions[0].text)) === '(All)');
  await closeSettings();

  await choose('50');
  await shows('back to 50: pages again', 50, 9);
});
