// Required attributes (components/tree-table/requiredValues.ts) where nodes are made without the Add dialog: rows of an
// imported file lacking one are left out (the dialog says so before, they can be copied after), links are read by the
// linked node's name; an outline, which holds only names, is refused; a class that requires something is not made from
// a reference's picker; the AI fill does not add rows that need what it can't fill. (AI rows looked up first: ai-fill.)
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const amount = `__Test_Claude_rqa_${stamp}`;
const person = `__Test_Claude_rqp_${stamp}`;
const email = `__Test_Claude_rqe_${stamp}`;
const people = { id: `__Test_Claude_rqc${stamp}`, name: `__Test_Claude_human_${stamp}` };
const anna = { id: `__Test_Claude_rqn${stamp}`, name: `__Test_Claude_Anna_${stamp}` };
const names = ['whole', 'no_amount', 'no_one'].map((each) => `__Test_Claude_rq_${each}_${stamp}`);
const csv = `Name,${amount},${person}\n${names[0]},"1,234.5",${anna.name.toUpperCase()}\n${names[1]},,${anna.name}\n${names[2]},5,Nobody\n`;

await e2e('required everywhere', async ({ page, check, client, cleanup, waitFor, synced }) => {
  const rowsHere = () => client('return (await c.fetchDataRows(a.t, new URLSearchParams({ q: a.stamp, per_page: "100" }))).data;', { t: TABLE, stamp });
  cleanup(() => client('await c.deleteRow("classes", a);', people.id));
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: people.id, id: anna.id }));
  cleanup(async () => { for (const each of await rowsHere()) await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: each.id }); });
  for (const column of [amount, person, email]) cleanup(() => client('await c.deleteCustomColumn(a);', column));
  await client(`
    await c.createRowClass('classes', a.people.id, a.people.name, '#2020c0');
    await c.createRow(a.people.id, a.anna.id, { full_name: a.anna.name, classes: [a.people.id] });
    await c.createCustomColumn(a.t, { title: a.amount, types: ['numeric'] }, a.amount);
    await c.createCustomColumn(a.t, { title: a.person, types: ['reference'], ref_table_id: a.people.id }, a.person);
    for (const column of [a.amount, a.person]) await c.setColumnSetting(column, 'required', true, a.t);
  `, { t: TABLE, people, anna, amount, person });
  await synced();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator(`[data-key^="header:${person}:"]`).first().waitFor();

  const focusTable = () => page.locator('[data-key^="header:full_name:"]').first().click({ position: { x: 12, y: 12 } });
  const importDialog = page.getByRole('dialog', { name: 'Import a file' });
  const openImport = async (name, mimeType, text) => {
    await focusTable();
    await page.keyboard.press('Alt+Shift+KeyI');
    await importDialog.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer: Buffer.from(text) });
  };
  const goesInto = async (header, target) => {
    await importDialog.getByRole('button', { name: new RegExp(`^Where “${header}” goes`) }).click();
    await page.keyboard.type(target);
    await page.keyboard.press('Enter');
  };
  await openImport(`__Test_Claude_${stamp}.csv`, 'text/csv', csv);
  check('a column of links takes a file’s column', await waitFor(() => importDialog.getByRole('button', { name: `Where “${person}” goes: ${person}` }).isVisible(), true));
  const notice = importDialog.getByRole('status');
  check('the dialog says which rows will be left out, and why', await waitFor(async () => {
    const text = await notice.innerText().catch(() => '');
    return text.startsWith('2 rows will be left out') && text.includes(amount) && text.includes(`"Nobody" in ${person}`);
  }, true), await notice.innerText().catch(() => '(nothing)'));
  if (process.env.E2E_LOOK) await page.screenshot({ path: process.env.E2E_LOOK });
  await goesInto(person, 'Leave out');
  check('without the required column no row can be added', await waitFor(() => importDialog.getByRole('alert').innerText().then((text) => text.startsWith('None of the rows can be added'), () => false), true)
    && await importDialog.getByRole('button', { name: 'Import', exact: true }).isDisabled());
  await goesInto(person, person);
  await importDialog.getByRole('button', { name: 'Import 1 row' }).click();
  const shown = (name) => page.locator('[data-key^="cell:"][data-key$=":full_name"]').filter({ hasText: name });
  await shown(names[0]).first().waitFor();
  const rowId = (await shown(names[0]).first().getAttribute('data-key')).split(':')[1];
  const cellText = (column) => page.locator(`[data-key="cell:${rowId}:${column}"]`).innerText().catch(() => '');
  check('the whole row is added, linked to the node of that name', await waitFor(async () => (await cellText(person)).includes(anna.name), true) && (await cellText(amount)).replace(/\D/g, '') === '12345', `${await cellText(person)} / ${await cellText(amount)}`);
  check('…the others are not', (await shown(names[1]).count()) + (await shown(names[2]).count()) === 0);
  await page.locator('[data-sonner-toast]').filter({ hasText: '2 rows not added' }).getByRole('button', { name: 'Copy them' }).click();
  const copied = () => page.evaluate(() => navigator.clipboard.readText()).then((text) => text.replace(/\r/g, '')).catch((error) => String(error));
  check('…and can be copied, with the names of the file’s columns', await waitFor(copied, [['Name', amount, person], [names[1], '', anna.name], [names[2], '5', 'Nobody']].map((cells) => cells.join('\t')).join('\n')), await copied());
  await synced();
  check('the server has the one row, with both values', JSON.stringify((await rowsHere()).map((each) => [each.full_name, each[amount], [each[person]].flat()])) === JSON.stringify([[names[0], 1234.5, [anna.id]]]), JSON.stringify(await rowsHere()).slice(0, 400));

  await openImport(`__Test_Claude_${stamp}.md`, 'text/markdown', `- ${names[1]}\n  - ${names[2]}\n`);
  check('an outline, which holds only names, is not imported here', await waitFor(() => importDialog.getByRole('alert').innerText().then((text) => text.includes(amount) && text.includes('holds only names'), () => false), true)
    && await importDialog.getByRole('button', { name: 'Import', exact: true }).isDisabled());
  await importDialog.getByRole('button', { name: 'Cancel' }).click();

  await focusTable();
  await page.keyboard.press('Alt+Shift+KeyF');
  const aiDialog = page.getByRole('dialog', { name: 'AI fill' });
  check('the AI fill adds no rows that need a link', await aiDialog.getByLabel('Add rows').isDisabled(), await aiDialog.locator('#ai-fill-rows-hint').innerText().catch(() => ''));
  await page.keyboard.press('Escape');

  const picker = page.locator('.item-picker');
  const openPicker = async (search) => {
    await page.locator(`[data-key="cell:${rowId}:${person}"]`).dblclick();
    await picker.getByPlaceholder('Search…').fill(search);
  };
  const newOne = `__Test_Claude_rq_new_${stamp}`;
  await openPicker(newOne);
  check('a class that requires nothing is made from the picker', await waitFor(() => picker.getByRole('button', { name: `New ${people.name} “${newOne}”` }).isEnabled(), true));
  await page.keyboard.press('Escape');
  await client(`
    await c.createCustomColumn(a.people.id, { title: a.email, types: ['text'] }, a.email);
    await c.setColumnSetting(a.email, 'required', true, a.people.id);
  `, { people, email });
  await synced();
  await openPicker(newOne);
  const why = picker.locator('.item-picker-create-why');
  check('one that does is not: the picker says what it needs, and links to its table', await waitFor(() => why.innerText().then((text) => text.includes(email), () => false), true)
    && (await why.getByRole('link').getAttribute('href')) === `/t/${people.id}`, await why.innerText().catch(() => '(nothing)'));
  await picker.getByPlaceholder('Search…').press('Enter');
  await page.waitForTimeout(500);
  check('…nor by Enter', await picker.isVisible());
  await page.keyboard.press('Escape');
});
