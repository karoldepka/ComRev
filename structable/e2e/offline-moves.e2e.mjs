// Moves made offline are all on the device at once, not one by one as each reaches the server: several nodes indented
// together, a column group taken apart — and the page closed right after. Online again the server has them all; a node
// moved back and forth meanwhile is in one place only (sync_core/src/enqueue.rs takes_over_move).
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const node = (name) => ({ id: `__Test_Claude_om_${name}_${stamp}`, full_name: `__Test_Claude_om_${name}_${stamp}` });
const [parent, one, two, three, elsewhere, wanderer] = ['0parent', '1one', '2two', '3three', '4elsewhere', '5wanderer'].map(node);
const nodes = [parent, one, two, three, elsewhere, wanderer];
const group = `__Test_Claude_omg_${stamp}`;
const columns = ['a', 'b'].map((each) => `__Test_Claude_omc_${each}_${stamp}`);
const PATIENT = { tries: 80, stepMs: 250 };

await e2e('offline moves', async ({ check, client: clientOf, cleanup, waitFor, openPage, synced: syncedOf }) => {
  const page = await openPage({ serviceWorkers: 'allow' });
  const client = (code, arg) => clientOf(code, arg, page);
  const synced = () => syncedOf(page);
  cleanup(synced);
  cleanup(() => client('for (const id of a.columns) await c.deleteCustomColumn(id);', { columns: [group, ...columns] }));
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: nodes.map((each) => each.id) }));
  await client(`
    for (const node of a.nodes) await c.createRow(a.t, node.id, { full_name: node.full_name });
    await c.createCustomColumn(a.t, { title: 'group ' + a.group, is_group: true }, a.group);
    for (const column of a.columns) await c.createCustomColumn(a.t, { title: column, types: ['text'], parent_ids: [a.group] }, column);
  `, { t: TABLE, nodes, group, columns });
  await synced();
  // The service worker keeps the pages it loads: from the second load on.
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const cell = (id) => page.locator(`[data-key="cell:${id}:full_name"]`);
  await cell(three.id).waitFor();
  await page.locator(`[data-key^="header:${group}:"]`).first().waitFor();
  const childrenOnServer = async (id) => (await client('return (await c.fetchDataRows(a.t, new URLSearchParams({ q: a.stamp, per_page: "100" }))).data;', { t: TABLE, stamp })).find((row) => row.id === id)?.parent_child ?? [];
  const groupedOnServer = async () => (await client('return await c.fetchCustomColumns(a);', TABLE)).filter((each) => columns.includes(each.id) && each.parent_ids?.length > 0).length;
  check('to begin with: a group of two columns', (await groupedOnServer()) === 2);

  cleanup(() => page.context().setOffline(false));
  await page.context().setOffline(true);
  await cell(one.id).click();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const waiting = () => client('return c.getQueueSummary().filter((change) => /^(place|move|remove)_relation_item$/.test(change.kind)).map((change) => change.data.item_id).join();', {});
  await page.keyboard.press('Tab');
  check('offline, all three moved nodes are on the device at once', await waitFor(waiting, [one.id, two.id, three.id].join(), { tries: 10, stepMs: 50 }), await waiting());

  await page.locator(`[data-key^="header:${group}:"]`).first().click({ button: 'right', position: { x: 12, y: 12 } });
  await page.getByPlaceholder('Search actions…').fill('ungroup');
  await page.getByRole('button', { name: /^Ungroup/ }).click();
  const queued = () => client('return c.getQueueSummary().length;', {});
  check('…and a group taken apart, its columns moved out first', await waitFor(queued, 6, { tries: 10, stepMs: 50 }), String(await queued()));
  await client(`
    const move = (from, to) => void c.moveRelationItem(a.t, from, to, 'parent_child', a.wanderer, '', '');
    void c.placeRelationItem(a.t, a.elsewhere, 'parent_child', a.wanderer, '', '');
    move(a.elsewhere, a.parent); move(a.parent, a.elsewhere); move(a.elsewhere, a.parent);
  `, { t: TABLE, elsewhere: elsewhere.id, parent: parent.id, wanderer: wanderer.id });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await cell(parent.id).waitFor();
  await page.context().setOffline(false);
  await synced();
  const childrenOfParent = async () => (await childrenOnServer(parent.id)).filter((id) => id !== wanderer.id).join();
  check('after closing the page offline, the server gets every node’s move, in order', await waitFor(childrenOfParent, [one.id, two.id, three.id].join(), PATIENT), await childrenOfParent());
  check('…the columns out of the group, the group gone', await waitFor(groupedOnServer, 0, PATIENT)
    && !(await client('return (await c.fetchCustomColumns(a)).map((each) => each.id);', TABLE)).includes(group));
  const places = [(await childrenOnServer(parent.id)).includes(wanderer.id), (await childrenOnServer(elsewhere.id)).includes(wanderer.id)];
  check('a node moved back and forth is in the last place only', places[0] && !places[1], JSON.stringify(places));
});
