// While nobody owns a table or class, its editors stand in for an owner (docs/auth.md): signed out, on a device that did
// not make them, they are offered to delete them, and the server takes it; so is what a table's items may hold below them.
import { e2e, runStamp } from './harness.mjs';

const stamp = runStamp();
const table = `__Test_Claude_everyones_${stamp}`;
const kind = `__Test_Claude_kind_${stamp}`;
const SOON = { tries: 60, stepMs: 250 };

await e2e('tables and classes nobody owns', async ({ check, client, cleanup, waitFor, openAddress, synced }) => {
  await client('await c.createTable({ id: a.table, title: a.table }); await c.createRowClass("classes", a.kind, a.kind);', { table, kind });
  let isTableLeft = true;
  let isKindLeft = true;
  cleanup(async () => {
    if (isTableLeft) await client('await c.deleteTable(a);', table);
    await client('await c.deleteRowClass("classes", a);', table);
    if (isKindLeft) await client('await c.deleteRowClass("classes", a);', kind);
  });
  await synced();

  const other = await openAddress(`/t/${table}`);
  other.setDefaultTimeout(20_000);
  await other.waitForFunction(() => globalThis.__structableSyncClient?.client);
  const told = 'return (await c.fetchTables()).filter((each) => each.id === a).map((each) => `${each.my_level} ${each.may_manage}`).join();';
  const said = await client(told, table, other);
  check('the server says that they manage it', said === 'edit true', said);
  await other.getByRole('button', { name: 'Actions', exact: true }).click();
  await other.getByRole('button', { name: 'View settings' }).click();
  check('what its items may hold can be chosen', await waitFor(() => other.getByText('Sub-items may be').isVisible(), true, SOON));

  /** The row of `id` in a list (tables, classes) by its address, and its menu. */
  const openMenu = async (list, id) => {
    await other.goto(new URL(`/t/${list}#${id}--full_name`, other.url()).href, { waitUntil: 'domcontentloaded' });
    await other.getByRole('button', { name: `Row actions for ${id}` }).first().click();
    await other.getByPlaceholder('Search actions…').fill('delete');
    return other.locator(`[data-key="cell:${id}:full_name"]`).first();
  };

  const listed = await openMenu('tables', table);
  const entryFor = (what) => other.getByRole('button', { name: `Delete ${what}`, exact: true });
  const confirm = () => other.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  check('its menu in the list of tables offers to delete it', await waitFor(() => entryFor('table').isVisible(), true, SOON));
  await entryFor('table').click();
  await confirm();
  check('…which takes it off the list', await waitFor(() => listed.isVisible(), false, SOON));
  await synced(other);
  const refused = await client('return c.rejected$.value.map((change) => `${change.target}: ${change.reason}`).join();', null, other);
  isTableLeft = (await client('return (await c.fetchTables()).some((each) => each.id === a);', table)) === true;
  check('…and the server takes it', !isTableLeft && refused === '', refused);

  const ofKind = await openMenu('classes', kind);
  check('so does the menu of a class', await waitFor(() => entryFor('class').isVisible(), true, SOON));
  await entryFor('class').click();
  await confirm();
  check('…which deletes it', await waitFor(() => ofKind.isVisible(), false, SOON));
  await synced(other);
  isKindLeft = (await client('return (await c.fetchRowClasses("classes")).some((each) => each.id === a);', kind)) === true;
  check('…on the server too', !isKindLeft);
});
