// Time tracked on the nodes of a shared table: everyone sees their own only, though both track on the same node.
import { e2e, newPerson, runStamp } from './harness.mjs';

const stamp = runStamp();
const table = `__Test_Claude_timed_${stamp}`;
const row = { id: `${table}_row`, name: `__Test_Claude_timed_row_${stamp}` };
const ana = newPerson('ana');
const bob = newPerson('bob');
const SOON = { tries: 60, stepMs: 250 };

const cell = (page) => page.locator(`[data-key$="${row.id}:full_name"]`).first();
const chip = (page) => page.getByRole('status', { name: `Timer running on ${row.name}` });
const isRunning = (page) => () => chip(page).isVisible();
/** The periods someone is told of, on this node: how many, and how many of them have ended. */
const PERIODS = `
  const rows = (await c.fetchDataRows("time_periods", new URLSearchParams({ per_page: "200" }))).data.filter((period) => period.node_id === a);
  return rows.length + " " + rows.filter((period) => period.when_ended).length;`;

async function toggleTimer(page) {
  await cell(page).click();
  await page.keyboard.press('Alt+t');
}

await e2e('time tracked by two people on one node', async ({ check, client, cleanup, waitFor, openAddress, synced }) => {
  const anas = await openAddress('/', { user: ana });
  await anas.waitForFunction(() => globalThis.__structableSyncClient?.client);
  cleanup(() => client('await c.deleteRow(a.t, a.id); await c.deleteTable(a.t);', { t: table, id: row.id }, anas).then(() => synced(anas)));
  await client('await c.createTable({ id: a.t, title: a.t }); await c.createRow(a.t, a.row.id, { full_name: a.row.name }); await c.setNodeGrant("tables", a.t, "email:" + a.bob, { level: "edit", shareUpTo: "none" });', { t: table, row, bob: bob.email }, anas);
  await synced(anas);
  await anas.goto(`${new URL(anas.url()).origin}/t/${table}`, { waitUntil: 'domcontentloaded' });
  const bobs = await openAddress(`/t/${table}`, { user: bob });
  await Promise.all([anas, bobs].map((page) => cell(page).waitFor()));

  await toggleTimer(anas);
  check('Ana’s timer runs', await waitFor(isRunning(anas), true, SOON));
  await synced(anas);
  check('…and nobody else hears of it', (await client(PERIODS, row.id, anas)) === '1 0' && (await client(PERIODS, row.id, bobs)) === '0 0' && !(await isRunning(bobs)()));
  await toggleTimer(bobs);
  check('Bob tracks his own time on the same node', await waitFor(isRunning(bobs), true, SOON));
  await synced(bobs);
  await toggleTimer(anas);
  check('Ana stops hers', await waitFor(isRunning(anas), false, SOON));
  await synced(anas);
  check('…and has one ended period, Bob one that still runs', (await client(PERIODS, row.id, anas)) === '1 1' && (await client(PERIODS, row.id, bobs)) === '1 0');
  await bobs.reload({ waitUntil: 'domcontentloaded' });
  check('Bob’s still runs after a reload', await waitFor(isRunning(bobs), true, SOON));
  await bobs.waitForFunction(() => globalThis.__structableSyncClient?.client);
  const refused = 'return c.rejected$.value.map((change) => `${change.target}: ${change.reason}`).join();';
  const reasons = [await client(refused, null, anas), await client(refused, null, bobs)].filter(Boolean);
  check('nothing was refused', reasons.length === 0, reasons.join());
}, { needsPeople: true });
