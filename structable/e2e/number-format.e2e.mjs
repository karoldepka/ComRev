// Number formats (services/viewFormats.ts, components/NumberFormatDialog.tsx): "Number format…" in a column's menu
// shows its numbers as currency (here euros with 2 decimals), here and on another device once synced; Ctrl+Z takes it back.
// Numbers typed as in Sheets ("($1,234.50)", "25%") are read as numbers.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const amount = `__Test_Claude_amount_${stamp}`;
const row = { id: `__Test_Claude_nf${stamp}`, name: `__Test_Claude_nf_${stamp}`, value: 1234.5 };
const second = { id: `__Test_Claude_nf2${stamp}`, name: `__Test_Claude_nf2_${stamp}`, value: 0.5 };

await e2e('number format', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  const cellOn = (onPage) => onPage.locator(`[data-key="cell:${row.id}:${amount}"]`);
  const cellText = (onPage) => cellOn(onPage).innerText().then((text) => text.trim(), () => '(not shown)');
  // As the browser's locale shows it (the check does not depend on the machine's language), with thousands apart the
  // Swiss way (services/viewFormats.ts).
  const eurosOf = (value) => page.evaluate((amount) => new Intl.NumberFormat(undefined, {
    style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true,
  }).formatToParts(amount).map((part) => (part.type === 'group' ? "'" : part.value)).join(''), value);
  const euros = await eurosOf(row.value);

  cleanup(() => client('await c.deleteCustomColumn(a);', amount));
  await client('await c.createCustomColumn(a.t, { title: a.amount, types: ["numeric"] }, a.amount);', { t: TABLE, amount });
  cleanup(() => client('await c.setViewColumnOption(a.t, "column_formats", a.amount, null);', { t: TABLE, amount }));
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [row.id, second.id] }));
  for (const { id, name, value } of [row, second]) {
    await client('await c.createRow(a.t, a.id, { full_name: a.name, [a.amount]: a.value });', { t: TABLE, id, name, amount, value });
  }
  await cellOn(page).waitFor();
  const plain = await cellText(page);
  check('the number shows as it is before any format', plain !== euros, plain);

  await page.locator(`[data-key^="header:${amount}:"]`).first().click({ button: 'right' });
  // A rare entry (under More…) until the column has a format: found by the menu's search.
  await page.getByPlaceholder('Search actions…').fill('number format');
  await page.getByRole('button', { name: 'Number format…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Number format of column/ });
  await dialog.getByRole('radio', { name: /^Currency/ }).check();
  await dialog.getByLabel('Decimals').fill('2');
  await dialog.getByLabel('Currency', { exact: true }).fill('EUR');
  check('the preview shows the column\'s number in euros', await dialog.getByText(euros, { exact: true }).isVisible());
  await dialog.getByRole('button', { name: 'Save' }).click();
  check('the cell shows the number in euros', await waitFor(() => cellText(page), euros), await cellText(page));

  // The bottom bar's totals of the selected cells, in the column's format too.
  await cellOn(page).click();
  await page.locator(`[data-key="cell:${second.id}:${amount}"]`).click({ modifiers: ['Shift'] });
  const sum = `Sum ${await eurosOf(row.value + second.value)}`;
  check('the selection\'s sum is in euros', await waitFor(() => page.getByText(sum).first().isVisible().catch(() => false), true), sum);

  await synced();
  const other = await openPage();
  await cellOn(other).waitFor();
  check('another device shows it the same', await waitFor(() => cellText(other), euros), await cellText(other));

  await cellOn(page).click();
  await page.keyboard.press('Control+KeyZ');
  check('Ctrl+Z shows the number as it was', await waitFor(() => cellText(page), plain), await cellText(page));

  // Typed as in Sheets (services/numberInput.ts): money, accounting negatives and percents are numbers.
  const typeInto = async (text) => {
    await cellOn(page).click();
    await page.keyboard.press('F2');
    // The editor takes the keys once it has the focus (it opens a moment after F2).
    await page.waitForFunction(() => {
      const focused = document.activeElement;
      return focused instanceof HTMLElement && (focused.isContentEditable || focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA');
    });
    await page.keyboard.press('Control+KeyA');
    // Cleared first: with the close-brackets setting, "(" typed over a selection puts it in parentheses.
    await page.keyboard.press('Delete');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  await typeInto('($1,234.50)');
  check('"($1,234.50)" typed is -1234.5', await waitFor(() => cellText(page), "-1'234.5"), await cellText(page));
  await typeInto('25%');
  check('"25%" typed is 0.25', await waitFor(() => cellText(page), '0.25'), await cellText(page));
});
