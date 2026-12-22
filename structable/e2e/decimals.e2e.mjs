// Decimals (utils/decimal.ts): numbers are stored as typed and calculated as decimals, so 0.1 + 0.2 is 0.3 in a
// calculated column, in the bottom bar's sum and in a formula typed into a cell; "57%" is stored as 0.57; a number with
// more digits than a number keeps is refused, saying what it would become, with the typed text still in the editor.
// Unit tests: utils/decimal.test.ts, services/formula.test.ts, services/numberInput.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const price = `__Test_Claude_price_${stamp}`;
const triple = `__Test_Claude_triple_${stamp}`;
const plus = `__Test_Claude_plus_${stamp}`;
const row = (key, value) => ({ id: `__Test_Claude_de${key}${stamp}`, name: `__Test_Claude_de_${key}_${stamp}`, value });
const first = row('a', 0.1);
const second = row('b', 0.2);
const TOO_LONG = '12345678901234567890';

await e2e('decimals', async ({ page, check, client, cleanup, waitFor, synced }) => {
  const cell = (rowId, column) => page.locator(`[data-key="cell:${rowId}:${column}"]`);
  const cellText = (rowId, column) => cell(rowId, column).innerText().then((text) => text.trim(), () => '(not shown)');
  const expectCell = async (name, rowId, column, expected) => check(name, await waitFor(() => cellText(rowId, column), expected), await cellText(rowId, column));
  /** The number as the server keeps it. */
  const stored = (rowId) => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.find((each) => each.id === a.id)?.[a.price] ?? null;
  `, { t: TABLE, q: stamp, id: rowId, price });
  const expectStored = async (name, rowId, expected) => {
    await synced();
    check(name, await waitFor(() => stored(rowId), expected, { tries: 20, stepMs: 500 }), String(await stored(rowId)));
  };

  cleanup(() => client('for (const id of a) await c.deleteCustomColumn(id);', [plus, triple, price]));
  await client(`
    await c.createCustomColumn(a.t, { title: a.price, types: ['numeric'] }, a.price);
    await c.createCustomColumn(a.t, { title: a.triple, expression: '_.' + a.price + ' * 3' }, a.triple);
    await c.createCustomColumn(a.t, { title: a.plus, expression: '_.' + a.price + ' + 0.2' }, a.plus);
  `, { t: TABLE, price, triple, plus });
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [first.id, second.id] }));
  for (const { id, name, value } of [first, second]) {
    await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.price]: a.value });', { t: TABLE, id, name, price, value });
  }
  await cell(first.id, price).waitFor();

  await expectCell('a calculated column adds decimals: 0.1 + 0.2 is 0.3', first.id, plus, '0.3');
  await expectCell('…and multiplies them: 0.1 * 3 is 0.3', first.id, triple, '0.3');
  await cell(first.id, price).click();
  await cell(second.id, price).click({ modifiers: ['Shift'] });
  const sum = await page.evaluate(() => `Sum ${new Intl.NumberFormat().format(0.3)}`);
  check('the bottom bar’s sum of 0.1 and 0.2 is 0.3', await waitFor(() => page.getByText(sum).first().isVisible().catch(() => false), true), sum);

  const editing = () => page.evaluate(() => {
    const focused = document.activeElement;
    const isEditor = focused instanceof HTMLElement && (focused.isContentEditable || focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA');
    return isEditor ? (focused.value ?? focused.textContent ?? '') : null;
  });
  const typeInto = async (text) => {
    await cell(first.id, price).click();
    await page.keyboard.press('F2');
    await waitFor(async () => (await editing()) !== null, true);
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Delete');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  await typeInto('19.99');
  await expectCell('19.99 * 3 is 59.97', first.id, triple, '59.97');
  await expectStored('19.99 is on the server as typed', first.id, 19.99);
  await typeInto('57%');
  await expectStored('"57%" is stored as 0.57', first.id, 0.57);
  await typeInto('=0.1 + 0.2');
  await expectStored('a formula typed into a cell stores 0.3', first.id, 0.3);
  await typeInto('0.12345678901234568');
  await expectStored('a 17-digit number comes back digit for digit', first.id, 0.12345678901234568);

  await typeInto(TOO_LONG);
  const warning = page.locator('[data-sonner-toast]', { hasText: 'more digits than a number keeps' }).first();
  check('a 20-digit number is refused, saying why', await warning.waitFor({ timeout: 8000 }).then(() => true, () => false));
  check('…what was typed stays in the editor', (await editing())?.trim() === TOO_LONG, String(await editing()));
  await page.keyboard.press('Control+KeyA');
  await page.keyboard.press('Delete');
  await page.keyboard.type('1.5');
  await page.keyboard.press('Enter');
  await expectStored('…and a shorter one is taken', first.id, 1.5);
});
