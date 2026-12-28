// What may be under what (components/tree-table/useNesting.ts, sync_model/src/nesting.rs): a class's rules are ticked in
// the view settings of its table; from then on a node goes only where its class and its parent's allow it, by keys, by
// pasting, by the pickers, and by a change of its classes, each time saying why not; what broke a rule before is marked;
// another device keeps to them too, and they are columns of the table of classes.
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const kind = (letter, name) => ({ id: `__Test_Claude_cr${letter}${stamp}`, name: `__Test_Claude_${name}_${stamp}`, color: '#2020c0' });
const task = kind('t', 'task');
const note = kind('n', 'note');
const row = (letter, classId, parentId) => ({ id: `__Test_Claude_cr${letter}${stamp}r`, name: `__Test_Claude_cr_${letter}_${stamp}`, classId, parentId });
const release = row('release', TABLE);
const next = row('next', TABLE);
const work = row('work', task.id, release.id);
const idea = row('idea', note.id, release.id);
const rows = [release, next, work, idea];

await e2e('class rules', async ({ page, check, client, cleanup, waitFor, openPage, openAddress, synced }) => {
  cleanup(() => client('for (const id of a) await c.deleteRow("classes", id);', [task.id, note.id]));
  cleanup(async () => {
    const ids = await client('return (await c.fetchDataRows(a.t, new URLSearchParams({ per_page: "500" }))).data.filter((each) => String(each.full_name).includes(a.stamp) || a.ids.includes(each.id)).map((each) => each.id);', { t: TABLE, stamp, ids: rows.map((each) => each.id) });
    await client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: [...new Set([...ids, ...rows.map((each) => each.id)])] });
  });
  cleanup(() => client(`
    await c.setClassNesting(a.t, 'allow_sub_items_class_ids', []);
    await c.setClassNesting(a.t, 'allow_parents_of_class_ids', []);
  `, { t: TABLE }));
  await client(`
    for (const each of a.classes) await c.createRowClass('classes', each.id, each.name, each.color);
    await c.setViewChildClasses(a.t, a.classes.map((each) => each.id));
    for (const { id, name, classId, parentId } of a.rows) {
      await c.createRow(a.t, id, { full_name: name, classes: [classId] }, parentId ? { parentId } : undefined);
    }
  `, { t: TABLE, classes: [note, task], rows });
  await synced();
  await page.reload({ waitUntil: 'domcontentloaded' });

  const nameCell = (each, onPage = page) => onPage.locator(`[data-key^="cell:"][data-key$="${each.id}:full_name"]`).first();
  const handle = (each, onPage = page) => onPage.locator(`tr[data-row-id="${each.id}"] .row-object-button`).first();
  const isMarked = (each, onPage = page) => handle(each, onPage).evaluate((button) => button.classList.contains('is-misplaced')).catch(() => null);
  const pathsNamed = (name) => page.locator('tr[data-path-key]', { hasText: name }).evaluateAll((found) => found.map((each) => each.getAttribute('data-path-key')));
  const said = (text) => waitFor(() => page.locator('[data-sonner-toast]').filter({ hasText: text }).first().isVisible(), true);
  const quiet = () => waitFor(() => page.locator('[data-sonner-toast]').count(), 0, { tries: 80 });
  const picker = page.locator('.item-picker');
  await nameCell(idea).waitFor();
  await nameCell(work).waitFor();
  check('nothing is marked without a rule', (await isMarked(idea)) === false);

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('button', { name: 'View settings' }).click();
  await page.getByText(/^Rules of the class /).click();
  const allowed = page.getByText(/^Under .* items there may only be$/).locator('..');
  const findClass = allowed.getByPlaceholder('Find a class');
  if (await findClass.isVisible()) await findClass.fill(task.name);
  await allowed.getByRole('checkbox', { name: task.name }).check();
  check('a class allowed under the table’s items is ticked in the view settings', await waitFor(() => allowed.getByRole('checkbox', { name: task.name }).isChecked(), true));
  if (process.env.E2E_LOOK) await page.screenshot({ path: process.env.E2E_LOOK });
  for (let open = 0; open < 2; open += 1) await page.keyboard.press('Escape');
  check('what is under an item against the rule stays, marked', await waitFor(() => isMarked(idea), true));
  check('…saying why', /Only .*task.* items may be under/.test(await handle(idea).getAttribute('title') ?? ''), await handle(idea).getAttribute('title') ?? '');
  check('…what the rule allows is not', (await isMarked(work)) === false);

  await nameCell(next).click();
  await page.keyboard.press('Control+Alt+Enter');
  const added = `__Test_Claude_cr_added_${stamp}`;
  await page.keyboard.type(added);
  await page.keyboard.press('Enter');
  await synced();
  const classesOf = (name) => client('return (await c.fetchDataRows(a.t, new URLSearchParams({ per_page: "500" }))).data.find((each) => each.full_name === a.name)?.classes ?? null;', { t: TABLE, name });
  const given = await classesOf(added);
  check('a new sub-item gets the class that is allowed there, not the view’s first', given?.length === 1 && given[0] === task.id, JSON.stringify(given));

  await nameCell(next).click();
  await page.keyboard.press('Control+Alt+Shift+Enter');
  const dialog = page.getByRole('dialog', { name: 'Add child row' });
  await dialog.getByLabel('Full Name').click();
  await page.keyboard.type(`__Test_Claude_cr_refused_${stamp}`);
  const addButton = dialog.getByRole('button', { name: 'Add child', exact: true });
  check('the Add dialog can add a sub-item', await waitFor(() => addButton.isEnabled(), true));
  await dialog.getByRole('button', { name: `Remove ${task.name}` }).click();
  await dialog.getByRole('button', { name: 'Choose classes…' }).click();
  await picker.getByPlaceholder('Search…').fill(note.name);
  await picker.getByRole('checkbox', { name: note.name }).check();
  await picker.getByRole('button', { name: 'Apply' }).click();
  check('…not of a class that may not be there, and says why', await waitFor(() => dialog.getByRole('alert').filter({ hasText: 'may be under' }).isVisible(), true) && await addButton.isDisabled());
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  const pasteInto = async (each, target) => {
    await nameCell(each).click();
    await page.keyboard.press('Control+KeyC');
    await said('Copied');
    await nameCell(target).click();
    await page.keyboard.press('Control+KeyV');
  };
  await pasteInto(idea, next);
  check('what is not allowed there is not pasted, and why is said', await said('may be under'));
  check('…it is nowhere else', (await pathsNamed(idea.name)).length === 1);
  await pasteInto(work, next);
  check('what is allowed is', await waitFor(async () => (await pathsNamed(work.name)).length, 2), JSON.stringify(await pathsNamed(work.name)));

  await quiet();
  await nameCell(next).click();
  await page.keyboard.press('Tab');
  const nextPath = await pathsNamed(next.name);
  if (nextPath[0] === next.id && !(await page.locator('[data-sonner-toast]').first().isVisible())) {
    // Tab moves the cursor (Settings): the menu's Indent does the same.
    await nameCell(next).click({ button: 'right' });
    await page.getByPlaceholder('Search actions…').fill('indent');
    await page.keyboard.press('Enter');
  }
  check('indenting under a node that may not hold it says why', await said('may be under'));
  check('…and moves nothing', (await pathsNamed(next.name)).join() === next.id, (await pathsNamed(next.name)).join());

  await nameCell(idea).click({ button: 'right' });
  await page.getByPlaceholder('Search actions…').fill('move into');
  await page.keyboard.press('Enter');
  await picker.getByPlaceholder('Search…').fill(next.name);
  const target = picker.locator('.item-picker-item', { hasText: next.name });
  await target.first().waitFor();
  check('“Move into” greys out the nodes that may not hold it', await target.first().getByRole('radio').isDisabled(), await target.first().getAttribute('title') ?? '');
  await page.keyboard.press('Escape');

  await nameCell(work).click();
  await page.keyboard.press('Alt+KeyC');
  await picker.getByPlaceholder('Search…').fill(note.name);
  await picker.getByRole('checkbox', { name: note.name }).check();
  await picker.getByPlaceholder('Search…').fill(task.name);
  await picker.getByRole('checkbox', { name: task.name }).uncheck();
  await quiet();
  await picker.getByRole('button', { name: 'Apply' }).click();
  check('classes that don’t go with its place are not given', await said('may be under'));
  const kept = await classesOf(work.name);
  check('…it keeps those it has', kept?.join() === task.id, JSON.stringify(kept));

  await synced();
  const other = await openPage();
  check('another device marks it too', await waitFor(() => isMarked(idea, other), true, { tries: 80 }));
  const classesPage = await openAddress(`/t/classes#${TABLE}--full_name`);
  const ruleCell = classesPage.locator(`[data-key="cell:${TABLE}:allow_sub_items_class_ids"]`).first();
  check('the table of classes has it as a column, by name', await waitFor(() => ruleCell.innerText().then((text) => text.includes(task.name), () => false), true, { tries: 80 }), `${SITE}/t/classes`);

  await client('await c.setClassNesting(a.t, "allow_sub_items_class_ids", []);', { t: TABLE }, other);
  check('once the rule is gone nothing is marked, here too', await waitFor(() => isMarked(idea), false, { tries: 80 }));
});
