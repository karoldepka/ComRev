// Tables are made, renamed and deleted offline like anything else: at once on screen, still there after a reload, on the
// server once it can be reached, and on other devices without reloading them. Any table opens offline, also one never
// opened on this device.
// Unit tests: services/tableList.test.ts (the list), services/nodeAddress.test.ts (the page of an address).
import { e2e, newPerson, runStamp, SITE } from './harness.mjs';

// Someone signed in: tables made signed out are nobody's, and not everyone may delete those.
const ana = newPerson('ana');

const stamp = runStamp();
const NAME = `__Test_Claude_offline_table_${stamp}`;
const RENAMED = `${NAME}_renamed`;
const ROW = { id: `__Test_Claude_ot${stamp}`, name: `__Test_Claude_row_${stamp}` };
const PATIENT = { tries: 60, stepMs: 500 };

await e2e('tables offline', async ({ check, client, cleanup, waitFor, openPage, openAddress, synced }) => {
  const [device, other] = await Promise.all([openPage({ user: ana, serviceWorkers: 'allow' }), openAddress('/', { user: ana })]);
  await other.waitForFunction(() => globalThis.__structableSyncClient?.client);
  let tableId = '';
  const title = (page) => () => page.locator('.table-title').innerText().catch(() => '');
  const cell = (page) => page.locator(`[data-key$="${ROW.id}:full_name"]`).first();
  const listed = (name) => () => client('return (await c.fetchTables()).some((table) => table.title === a);', name, other);
  const inList = (page) => page.locator(`[data-key$="${tableId}:full_name"]`).first();

  // The service worker keeps the pages it loads: from the second load on.
  await device.waitForFunction(() => navigator.serviceWorker.controller);
  await device.reload({ waitUntil: 'domcontentloaded' });
  await device.waitForFunction(() => globalThis.__structableSyncClient?.client);
  await synced(device);

  // ── Offline ──
  await device.context().setOffline(true);
  await device.getByRole('button', { name: 'Table menu' }).click();
  await device.getByRole('button', { name: '+ Add table' }).click();
  const dialog = device.getByRole('dialog', { name: 'New table' });
  await dialog.getByLabel('Full Name').first().click();
  await device.keyboard.type(NAME);
  const startedAt = performance.now();
  await dialog.getByRole('button', { name: 'Create table' }).click();
  check('offline, a new table opens at once', await waitFor(title(device), NAME, { tries: 40, stepMs: 50 }), `${Math.round(performance.now() - startedAt)} ms ${await title(device)()}`);
  tableId = decodeURIComponent(new URL(device.url()).pathname.split('/')[2] ?? '');
  cleanup(async () => {
    await device.context().setOffline(false);
    await client('await c.deleteRow(a.t, a.id); await c.deleteTable(a.t);', { t: tableId, id: ROW.id }, device);
    await synced(device);
  });
  await client('void c.createRow(a.t, a.row.id, { full_name: a.row.name });', { t: tableId, row: ROW }, device);

  await device.locator('.table-title').click();
  await device.locator('.table-title-input').fill(RENAMED);
  await device.keyboard.press('Enter');
  check('…is renamed', await waitFor(title(device), RENAMED));

  await device.reload({ waitUntil: 'domcontentloaded' });
  check('…is there after a reload, though it was never loaded from the server', await waitFor(title(device), RENAMED, PATIENT), await title(device)());
  check('…with its row', await cell(device).waitFor({ timeout: 15_000 }).then(() => true, () => false));
  const waiting = await device.locator('.sync-indicator').getAttribute('aria-label');
  check('…and the status says that it waits here', /^Offline · \d+ changes saved here$/.test(waiting), waiting);
  await device.locator('.sync-indicator').click();
  const panel = await device.locator('.sync-panel').innerText();
  check('…in plain words', panel.includes('Make the table') && !panel.includes(tableId), panel.slice(0, 300));
  check('…without the browser’s own words for it', !/fetch|error/i.test(panel), panel.slice(0, 300));
  await device.keyboard.press('Escape');

  await device.goto(`${SITE}/`, { waitUntil: 'domcontentloaded' });
  check('the list of tables opens offline, never opened before', await waitFor(() => inList(device).innerText().catch(() => ''), RENAMED, PATIENT));

  // ── Online ──
  await device.context().setOffline(false);
  await synced(device);
  check('back online: it is on the server', await waitFor(listed(RENAMED), true, PATIENT));
  check('…and shows in the list on another device', await waitFor(() => inList(other).innerText().catch(() => ''), RENAMED, PATIENT));

  // ── Live, on the other device ──
  await client('history.pushState(null, "", "/t/" + a);', tableId, other);
  check('there it opens too', await cell(other).waitFor({ timeout: 15_000 }).then(() => true, () => false));
  await client('await c.renameTable(a.id, a.name);', { id: tableId, name: NAME }, device);
  check('…its new name shows live', await waitFor(title(other), NAME), await title(other)());
  await client('await c.deleteTable(a);', tableId, device);
  check('…and that it was deleted', await waitFor(() => other.getByRole('heading', { name: /was deleted/ }).isVisible(), true, PATIENT));
}, { needsPeople: true });
