// A browser that can't store changes (its storage is full, hangs, or is not there): the status says that they are in
// this tab only, they are stored as soon as that works again, and they reach the server either way.
// Unit tests: sync_core (what is marked as only here), services/syncState.test.ts (the words).
import { e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = (key) => ({ id: `__Test_Claude_ds${key}${stamp}`, name: `__Test_Claude_storage_${key}_${stamp}` });
const PATIENT = { tries: 60, stepMs: 1000 };

await e2e('device storage', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  const rows = [];
  const make = (key, onPage) => {
    const made = row(key);
    rows.push(made.id);
    // Not waited for: with a storage that hangs, it takes a while.
    return client('void c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, ...made }, onPage);
  };
  cleanup(() => client('for (const id of a.rows) await c.deleteRow(a.t, id);', { t: TABLE, rows }));
  const status = (onPage) => () => onPage.locator('.sync-indicator').getAttribute('aria-label');
  const isOnServer = (key) => () => client('return (await c.fetchDataRows(a.t, new URLSearchParams({ q: a.name, per_page: "5" }))).data.length;', { t: TABLE, name: row(key).name });
  const warning = (onPage) => onPage.getByText('This device can’t save your changes');

  const full = async () => {
    const device = await openPage();
    await synced(device);
    const browser = await device.context().newCDPSession(device);
    await device.context().setOffline(true);
    await browser.send('Storage.overrideQuotaForOrigin', { origin: new URL(SITE).origin, quotaSize: 1 });
    // Until then Chrome goes by the room there was when it last looked.
    await device.waitForTimeout(31_000);
    await make('full', device);
    check('storage full: the status says the change is in this tab only', await waitFor(status(device), '1 change only in this tab'), await status(device)());
    check('…and so does a message', await waitFor(() => warning(device).isVisible(), true));
    await device.locator('.sync-indicator').click();
    const heading = await device.locator('.sync-panel-header').first().innerText();
    check('…and the panel says why', /browser's storage is full/.test(heading), heading);
    await browser.send('Storage.overrideQuotaForOrigin', { origin: new URL(SITE).origin });
    check('room again: it is stored by itself', await waitFor(status(device), 'Offline · 1 change saved here', PATIENT), await status(device)());
    check('…the message goes', await waitFor(() => warning(device).isVisible(), false));
    await device.context().setOffline(false);
    check('…and it reaches the server', await waitFor(isOnServer('full'), 1, PATIENT));
  };

  const hanging = async () => {
    const device = await openPage();
    await synced(device);
    // Writes are made but never said to be done.
    await device.evaluate(() => Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { set() {}, configurable: true }));
    const madeAt = performance.now();
    await make('hang', device);
    check('storage that hangs: the change goes out all the same, soon', await waitFor(isOnServer('hang'), 1, PATIENT) && performance.now() - madeAt < 8000, `${Math.round(performance.now() - madeAt)} ms`);
    await make('next', device);
    check('…and the next one', await waitFor(isOnServer('next'), 1, PATIENT));
    const startedAt = performance.now();
    await make('third', device);
    check('once that is known, changes no longer wait for it', await waitFor(isOnServer('third'), 1, PATIENT) && performance.now() - startedAt < 8000, `${Math.round(performance.now() - startedAt)} ms`);
    // By now the storage counts as not answering.
    await device.waitForTimeout(Math.max(0, 14_000 - (performance.now() - madeAt)));
    check('…and nobody is warned about changes that the server has', !(await warning(device).isVisible()), await status(device)());
  };

  const missing = async () => {
    const device = await openPage();
    await device.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('not here', 'SecurityError'); }; });
    await device.reload({ waitUntil: 'domcontentloaded' });
    await device.locator('.sync-indicator').waitFor();
    await synced(device);
    await device.context().setOffline(true);
    await make('none', device);
    check('no storage at all: the status says so too', await waitFor(status(device), '1 change only in this tab', PATIENT), await status(device)());
    await device.context().setOffline(false);
    check('…and the change reaches the server', await waitFor(isOnServer('none'), 1, PATIENT));
  };

  await Promise.all([full(), hanging(), missing()]);
});
