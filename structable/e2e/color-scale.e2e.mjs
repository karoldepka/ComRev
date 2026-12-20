// Color scales (services/viewColors.ts scaleShade): "Color cells…" → shade the numbers from the lowest to the highest;
// the lowest, middle and highest cells get the low color, a half-way mix and the high color; Ctrl+Z takes it back.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const score = `__Test_Claude_scale_${stamp}`;
const node = (key, value) => ({ id: `__Test_Claude_cs${key}${stamp}`, name: `__Test_Claude_cs_${stamp}_${key}`, value });
const rows = [node('a', 0), node('b', 50), node('c', 100)];

await e2e('color scale', async ({ page, check, client, cleanup, waitFor }) => {
  const cell = (row) => page.locator(`[data-key="cell:${row.id}:${score}"]`);
  const shadeOf = (row) => cell(row).evaluate((element) => (element.classList.contains('cell-scaled') ? element.style.getPropertyValue('--cell-shade') : ''))
    .catch(() => '(not shown)');
  const backgroundOf = (row) => cell(row).evaluate((element) => getComputedStyle(element).backgroundColor);

  cleanup(() => client('await c.deleteCustomColumn(a);', score));
  await client('await c.createCustomColumn(a.t, { title: a.score, types: ["numeric"] }, a.score);', { t: TABLE, score });
  cleanup(() => client('await c.setViewColumnOption(a.t, "column_colors", a.score, null);', { t: TABLE, score }));
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  for (const row of rows) {
    await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.score]: a.value });', { t: TABLE, id: row.id, name: row.name, score, value: row.value });
  }
  await cell(rows[2]).waitFor();

  await page.locator(`[data-key^="header:${score}:"]`).first().click({ button: 'right' });
  await page.getByPlaceholder('Search actions…').fill('color');
  await page.getByRole('button', { name: 'Color cells…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Colors of column/ });
  await dialog.getByText(/a color scale/).click();
  check('the preview shows the lowest, middle and highest numbers', await dialog.getByLabel('Preview of the scale').innerText().then((text) => /0\s+50\s+100/.test(text)));
  await dialog.getByRole('button', { name: 'Save' }).click();

  const [low, middle, high] = rows;
  check('the lowest number gets the low color', await waitFor(() => shadeOf(low), 'color-mix(in oklab, var(--cell-green) 0%, var(--cell-red))'), await shadeOf(low));
  check('the middle one a half-way mix', (await shadeOf(middle)) === 'color-mix(in oklab, var(--cell-green) 50%, var(--cell-red))', await shadeOf(middle));
  check('the highest the high color', (await shadeOf(high)) === 'color-mix(in oklab, var(--cell-green) 100%, var(--cell-red))', await shadeOf(high));
  check('the shades really differ on screen', (await backgroundOf(low)) !== (await backgroundOf(high)), `${await backgroundOf(low)} / ${await backgroundOf(high)}`);

  await cell(middle).click();
  await page.keyboard.press('Control+KeyZ');
  check('Ctrl+Z takes the scale back', await waitFor(() => shadeOf(low), ''));
});
