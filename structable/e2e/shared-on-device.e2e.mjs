// What stays on a device of what was shared with someone: nothing once it is closed to them (a table that is open, one
// that is not, one closed while the device was off), except their own changes, which are kept as refused; and what one
// person read here is not shown to the next one who uses the browser.
// Unit tests: services/offlineReads.test.ts, sync_core/src/kept_operations.rs.
import { BACKEND, e2e, newPerson, runStamp, SESSION_KEY, SITE } from './harness.mjs';
import { sessionOf } from './localServer.mjs';

const stamp = runStamp();
const ana = newPerson('ana');
const bob = newPerson('bob');
const cleo = newPerson('cleo');
const SOON = { tries: 60, stepMs: 250 };
const SENDING = '**/structable.Sync/ApplyOps';

const table = (key) => ({ id: `__Test_Claude_${key}_${stamp}`, row: `__Test_Claude_${key}row${stamp}`, secret: `secret_${key}_${stamp}` });
const [open, away, off] = ['open', 'away', 'off'].map(table);
const tables = [open, away, off];

const sessionText = (person) => JSON.stringify(sessionOf(person, process.env.E2E_SIGNING_KEY));
const cell = (page, { row }) => page.locator(`[data-key$="${row}:full_name"]`).first();
const isShown = (locator) => () => locator.isVisible();
const closedMeanwhile = (page) => page.getByRole('heading', { name: 'This table is no longer open to you' });

/** How often a text is in what the browser keeps on this device (its databases, but not the changes made here). */
const keptOnDevice = (page, text) => page.evaluate(async (wanted) => {
  const read = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  let found = 0;
  for (const name of ['structable-read-cache', 'structable_operations']) {
    if (!(await indexedDB.databases()).some((database) => database.name === name)) continue;
    const database = await read(indexedDB.open(name));
    for (const store of database.objectStoreNames) {
      const values = await read(database.transaction(store).objectStore(store).getAll());
      found += values.filter((value) => JSON.stringify(value).includes(wanted)).length;
    }
    database.close();
  }
  return found;
}, text);

await e2e('what stays on a device of what was shared', async ({ check, client, cleanup, waitFor, openAddress, synced }) => {
  const anas = await openAddress('/', { user: ana });
  await anas.waitForFunction(() => globalThis.__structableSyncClient?.client);
  cleanup(() => client('for (const t of a) { await c.deleteRow(t.id, t.row); await c.deleteTable(t.id); }', tables, anas).then(() => synced(anas)));
  const share = (id, level) => client(
    'await c.setNodeGrant("tables", a.id, "email:" + a.email, a.level ? { level: a.level, shareUpTo: "none" } : null);', { id, email: bob.email, level }, anas,
  ).then(() => synced(anas));
  await client('for (const t of a) { await c.createTable({ id: t.id, title: t.id }); await c.createRow(t.id, t.row, { full_name: t.secret }); }', tables, anas);
  for (const { id } of tables) await share(id, 'edit');

  // Bob opens each, and the history of one.
  const bobs = await openAddress(`/t/${away.id}`, { user: bob });
  for (const each of [away, off, open]) {
    if (each !== away) await bobs.goto(`${SITE}/t/${each.id}`, { waitUntil: 'domcontentloaded' });
    await cell(bobs, each).waitFor();
    await client(`const session = JSON.parse(localStorage.getItem(a.key));
      const history = await fetch(a.backend + '/tables/' + a.id + '/history', { headers: { authorization: 'Bearer ' + session.access_token } });
      await c.keepHistory(await history.json());`, { id: each.id, backend: BACKEND, key: SESSION_KEY }, bobs);
  }
  const kept = (each) => () => keptOnDevice(bobs, each.secret);
  check('what Bob opened is kept on his device', (await kept(open)()) > 0 && (await kept(away)()) > 0 && (await kept(off)()) > 0);

  // ── Someone else on the same browser ──
  const next = await bobs.context().newPage();
  await next.route((url) => url.port === new URL(BACKEND).port, (route) => route.abort('internetdisconnected'));
  await next.addInitScript(([key, session]) => { sessionStorage.setItem('e2e.signedIn', '1'); localStorage.setItem(key, session); },
    [SESSION_KEY, sessionText(cleo)]);
  await next.goto(`${SITE}/t/${off.id}`, { waitUntil: 'domcontentloaded' });
  await next.waitForTimeout(3000);
  check('signed in as someone else, offline: nothing of what Bob read shows', !(await next.content()).includes(off.secret));
  await next.close();
  await bobs.evaluate(([key, session]) => localStorage.setItem(key, session), [SESSION_KEY, sessionText(bob)]);
  await bobs.reload({ waitUntil: 'domcontentloaded' });
  await cell(bobs, open).waitFor();
  check('…and Bob has his copies still', (await kept(off)()) > 0);

  // ── Closed while he looks at it, with a change that did not go out yet ──
  await bobs.route(SENDING, (route) => route.abort('internetdisconnected'));
  const mine = `mine_${stamp}`;
  await client('await c.upsertCellValue(a.row, "full_name", a.mine, a.id);', { ...open, mine }, bobs);
  await share(away.id, null);
  await share(open.id, null);
  check('the table he looks at closes, and says that it is no longer open to him', await waitFor(isShown(closedMeanwhile(bobs)), true, SOON));
  check('…its name and rows are gone from the page', !(await bobs.content()).includes(open.secret));
  check('…and from his device', await waitFor(kept(open), 0, SOON), `${await kept(open)()} left`);
  check('…so are those of a table closed while he looked at another one', await waitFor(kept(away), 0, SOON), `${await kept(away)()} left`);
  check('…what is still shared stays', (await kept(off)()) > 0);
  await bobs.unroute(SENDING);
  await client('c.triggerFlush();', null, bobs);
  const refused = () => client('return c.getRejectedChanges().filter((change) => JSON.stringify(change.data).includes(a)).length;', mine, bobs);
  check('his change that did not go out is kept, as refused', await waitFor(refused, 1, SOON));
  // (The page of a closed table shows the sync status too.)
  await bobs.locator('.sync-indicator').click();
  const panel = bobs.locator('.sync-panel');
  check('…and is in the sync panel, to copy or discard', await waitFor(async () => (await panel.innerText()).includes(mine), true, SOON), (await panel.innerText()).slice(0, 300));

  // ── Closed while his device was off ──
  await bobs.goto('about:blank');
  await share(off.id, null);
  await bobs.goto(`${SITE}/`, { waitUntil: 'domcontentloaded' });
  await bobs.waitForFunction(() => globalThis.__structableSyncClient?.client);
  check('closed while his device was off: gone once it is on again, without opening that table', await waitFor(kept(off), 0, SOON), `${await kept(off)()} left`);
}, { needsPeople: true });
