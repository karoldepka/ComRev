// The server's live events (services/sharedEventStream.ts): the tabs of a browser share one stream, held by one of them.
// When the browser freezes that tab, another takes the stream over and shows what was missed; when the server is not
// heard at all, the page says so instead of "synced". Both take a while (silence is what tells), so side by side.
// Unit tests: services/tabLeader.test.ts, services/liveness.test.ts, sync_core/src/event_stream.rs.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = (key) => ({ id: `__Test_Claude_li${key}${stamp}`, name: `__Test_Claude_live_${key}_${stamp}` });
const PATIENT = { tries: 100, stepMs: 1000 };

await e2e('live stream', async ({ page, check, client, cleanup, waitFor, openPage, openTab, synced }) => {
  const make = async ({ id, name }) => {
    cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id }));
    await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id, name });
    await synced();
  };
  const shows = (onPage, { id }) => () => onPage.locator(`[data-key$="${id}:full_name"]`).first().isVisible();
  const status = (onPage) => () => onPage.locator('.sync-indicator').getAttribute('aria-label');

  const frozenTab = async () => {
    const holder = await openPage();
    await holder.waitForTimeout(1500);
    const other = await openTab(holder);
    const [before, during, after] = [row('b'), row('d'), row('a')];
    await make(before);
    check('a tab shows live what happens elsewhere, from the stream another tab holds', await waitFor(shows(other, before), true));
    const browser = await holder.context().newCDPSession(holder);
    await browser.send('Page.setWebLifecycleState', { state: 'frozen' });
    await make(during);
    check('the tab that holds the stream frozen: the other takes it over, and shows what it missed', await waitFor(shows(other, during), true, PATIENT));
    await make(after);
    check('…and is live again', await waitFor(shows(other, after), true));
    await browser.send('Page.setWebLifecycleState', { state: 'active' });
  };

  const silentServer = async () => {
    const lonely = await openPage();
    await lonely.route('**/structable.Sync/Subscribe', (route) => route.abort('connectionrefused'));
    await lonely.reload({ waitUntil: 'domcontentloaded' });
    await lonely.locator('.sync-indicator').waitFor();
    check('a page that has just opened gives the server time to speak', (await status(lonely)()) !== 'Not connected', await status(lonely)());
    check('the server is not heard: the page says so', await waitFor(status(lonely), 'Not connected', PATIENT), await status(lonely)());
    await lonely.unroute('**/structable.Sync/Subscribe');
    await lonely.evaluate(() => window.dispatchEvent(new Event('focus')));
    check('…until it is heard again', await waitFor(status(lonely), 'All Changes Synced!'), await status(lonely)());
  };

  await Promise.all([frozenTab(), silentServer()]);
});
