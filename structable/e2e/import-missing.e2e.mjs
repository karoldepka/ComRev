// Names in a file that fit no node (components/tree-table/importRead.ts missingNodes): the import says which, and makes
// those nodes when asked, in the class that the column links to; one undo takes the rows and them back, redo brings both.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const person = `__Test_Claude_imp_${stamp}`;
const people = { id: `__Test_Claude_imc${stamp}`, name: `__Test_Claude_human_${stamp}` };
const anna = { id: `__Test_Claude_imn${stamp}`, name: `__Test_Claude_Anna_${stamp}` };
const [ola, zed] = ['Ola', 'Zed'].map((each) => `__Test_Claude_${each}_${stamp}`);
const names = ['known', 'new', 'new_too', 'without'].map((each) => `__Test_Claude_im_${each}_${stamp}`);
const csv = `Name,${person}\n${names[0]},${anna.name}\n${names[1]},${ola}\n${names[2]},${ola.toUpperCase()}\n${names[3]},\n`;

await e2e('import: missing nodes', async ({ page, check, client, cleanup, waitFor, synced }) => {
  const rowsOf = (tableId) => client('return (await c.fetchDataRows(a.t, new URLSearchParams({ q: a.stamp, per_page: "100" }))).data;', { t: tableId, stamp });
  const peopleNow = async () => (await rowsOf(people.id)).map((each) => each.full_name).filter((name) => name !== anna.name).sort().join();
  cleanup(() => client('await c.deleteRow("classes", a);', people.id));
  for (const tableId of [people.id, TABLE]) cleanup(async () => { for (const each of await rowsOf(tableId)) await client('await c.deleteRow(a.t, a.id);', { t: tableId, id: each.id }); });
  cleanup(() => client('await c.deleteCustomColumn(a);', person));
  await client(`
    await c.createRowClass('classes', a.people.id, a.people.name, '#2020c0');
    await c.createRow(a.people.id, a.anna.id, { full_name: a.anna.name, classes: [a.people.id] });
    await c.createCustomColumn(a.t, { title: a.person, types: ['reference'], ref_table_id: a.people.id }, a.person);
  `, { t: TABLE, people, anna, person });
  await synced();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator(`[data-key^="header:${person}:"]`).first().waitFor();

  const focusTable = () => page.locator('[data-key^="header:full_name:"]').first().click({ position: { x: 12, y: 12 } });
  const dialog = page.getByRole('dialog', { name: 'Import a file' });
  const openImport = async (text) => {
    await focusTable();
    await page.keyboard.press('Alt+Shift+KeyI');
    await dialog.locator('input[type="file"]').setInputFiles({ name: `__Test_Claude_${stamp}.csv`, mimeType: 'text/csv', buffer: Buffer.from(text) });
  };
  const offer = dialog.locator('.import-missing');
  await openImport(csv);
  check('the import says which node the file names and nobody has', await waitFor(() => offer.innerText().then((text) => text.startsWith('Make 1 node ') && text.includes(`“${ola}” (${people.name})`), () => false), true), await offer.innerText({ timeout: 500 }).catch(() => '(nothing)'));
  check('…and does not make it unasked', !(await offer.getByRole('checkbox').isChecked()));
  await offer.getByRole('checkbox').check();
  if (process.env.E2E_LOOK) await page.screenshot({ path: process.env.E2E_LOOK });
  await dialog.getByRole('button', { name: 'Import 4 rows' }).click();
  const shown = (name) => page.locator('[data-key^="cell:"][data-key$=":full_name"]').filter({ hasText: name });
  await shown(names[1]).first().waitFor();
  const linkOf = async (name) => {
    const rowId = (await shown(name).first().getAttribute('data-key')).split(':')[1];
    // (The class's badge is before the name.)
    return (await page.locator(`[data-key="cell:${rowId}:${person}"]`).innerText()).trim().split(/\s+/).at(-1);
  };
  const links = async () => (await Promise.all([names[0], names[1], names[2]].map(linkOf))).join();
  check('the rows link to it, those that named it in capitals too', await waitFor(links, [anna.name, ola, ola].join()), await links());
  await synced();
  check('it is one node of that class', (await peopleNow()) === ola, await peopleNow());

  await focusTable();
  await page.keyboard.press('Control+KeyZ');
  check('one undo takes the rows back', await waitFor(() => shown(names[1]).count(), 0) && await waitFor(() => shown(names[3]).count(), 0));
  await synced();
  check('…and the node made for them', await waitFor(peopleNow, ''), await peopleNow());
  await page.keyboard.press('Control+KeyY');
  await shown(names[2]).first().waitFor();
  check('redo brings both back', await waitFor(links, [anna.name, ola, ola].join()), await links());
  await synced();
  check('…on the server too', await waitFor(peopleNow, ola), await peopleNow());

  await openImport(`Name,${person}\n${names[0]} 2,${ola}\n${names[1]} 2,${zed}\n`);
  check('a node made by an import is found by the next one', await waitFor(() => offer.innerText().then((text) => text.includes(zed) && !text.includes(ola), () => false), true), await offer.innerText({ timeout: 500 }).catch(() => '(nothing)'));
  await dialog.getByRole('button', { name: 'Import 2 rows' }).click();
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'could not be read' });
  check('unasked, that cell stays empty and the app says so', await waitFor(() => toast.innerText().then((text) => text.includes(zed), () => false), true) && (await peopleNow()) === ola);
});
