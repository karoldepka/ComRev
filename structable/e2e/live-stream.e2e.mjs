// The server's live events (services/sharedEventStream.ts): the tabs of a browser share one stream, held by one of them.
// When the browser freezes that tab, another takes the stream over and shows what was missed; when the server is not
// heard at all, the page says so instead of "synced". Both take a while (silence is what tells), so side by side.
// And what happens elsewhere while a page's own read is still on its way: the older answer must not undo it.
// Unit tests: services/tabLeader.test.ts, services/liveness.test.ts, services/heardChanges.test.ts, services/whenSeen.test.ts, sync_core/src/event_stream.rs.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = (key) => ({ id: `__Test_Claude_li${key}${stamp}`, name: `__Test_Claude_live_${key}_${stamp}` });
const PATIENT = { tries: 100, stepMs: 1000 };
const READ_HELD_MS = 3000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

  const slowRead = async () => {
    const reader = await openPage();
    const [there, during] = [row('t'), row('w')];
    await make(there);
    await waitFor(shows(reader, there), true);
    // From now on this page's reads of rows are answered with what is there now, but only some seconds later.
    let answered = 0;
    await reader.route('**/structable.Sync/ListRepos', async (route) => {
      const answer = await route.fetch();
      await sleep(READ_HELD_MS);
      await route.fulfill({ response: answer });
      answered += 1;
    });
    const asked = reader.waitForRequest('**/structable.Sync/ListRepos');
    await reader.reload({ waitUntil: 'domcontentloaded' });
    await asked;
    await sleep(500);
    await make(during);
    await client('await c.upsertCellValue(a.id, "full_name", a.name, a.t);', { t: TABLE, id: there.id, name: `${there.name}_renamed` });
    await synced();
    await waitFor(() => answered > 0, true);
    await sleep(500);
    const nameThere = () => reader.locator(`[data-key$="${there.id}:full_name"]`).first().innerText();
    check('made elsewhere while the page was reading: shown when its read is answered', await waitFor(shows(reader, during), true));
    check('…and so is what was changed', await waitFor(async () => (await nameThere()).includes('_renamed'), true), await nameThere());
    await reader.unrouteAll({ behavior: 'ignoreErrors' });
  };

  // As on a connection that died without a word: the reads of the rows never get an answer, until it is back.
  const lostRead = async () => {
    const waiting = await openPage();
    const address = waiting.url();
    // Made while the page is away: its copy on the device lacks it, and nothing tells it later.
    await waiting.goto('about:blank');
    const there = row('l');
    await make(there);
    let [lost, answered] = [0, 0];
    const backAt = Date.now() + 15_000;
    await waiting.route('**/structable.Sync/ListRepos', (route) => {
      // (Other tables' rows, the classes' say, are read too.)
      if (!route.request().postDataBuffer()?.includes(TABLE)) return route.continue();
      if (Date.now() < backAt) {
        lost += 1;
        return undefined;
      }
      answered += 1;
      return route.continue();
    });
    await waiting.goto(address, { waitUntil: 'domcontentloaded' });
    const reloadedAt = Date.now();
    // (Given up after 45 s.)
    const said = new Set();
    const isThere = async () => {
      const isShown = await shows(waiting, there)();
      if (!isShown) said.add(await status(waiting)());
      return isShown;
    };
    check('reads that get no answer are asked for again, and their rows show', await waitFor(isThere, true, PATIENT) && lost > 0 && answered > 0, `after ${Date.now() - reloadedAt} ms; ${lost} lost, ${answered} answered`);
    check('…and until then the status does not say that all is well', !said.has('All Changes Synced!'), [...said].join(', '));
    await waiting.unrouteAll({ behavior: 'ignoreErrors' });
  };

  await Promise.all([frozenTab(), silentServer(), slowRead(), lostRead()]);
});
