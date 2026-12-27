// One page leads to another (tables, their columns, the list of tables, a node, a whiteboard) without loading a page:
// from the menu, by links, and back and forward in the browser's history. Ctrl-click still opens a tab.
// Unit tests: services/nodeAddress.test.ts (the page of an address). Offline: tables-offline.e2e.mjs.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const ROW = { id: `__Test_Claude_pip${stamp}`, name: `__Test_Claude_pip_${stamp}` };

await e2e('pages in place', async ({ page, check, client, cleanup, waitFor, synced }) => {
  cleanup(async () => { await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: ROW.id }); });
  await client('await c.createRow(a.t, a.row.id, { full_name: a.row.name });', { t: TABLE, row: ROW });
  await synced();

  const pageRequests = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() || request.headers()['rsc'] || request.url().includes('_rsc=')) pageRequests.push(request.url());
  });
  await page.evaluate(() => { globalThis.__sameDocument = true; });

  const path = () => decodeURIComponent(new URL(page.url()).pathname);
  const title = () => page.locator('.table-title').innerText().catch(() => '');
  const showsRow = () => page.locator(`[data-key$="${ROW.id}:full_name"]`).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const backLink = page.locator('.table-back-link');
  const choose = async (label) => {
    await page.getByRole('button', { name: 'Table menu' }).click();
    await page.locator('.table-dropdown').getByText(label, { exact: true }).click();
  };
  const tableTitle = await title();
  const TABLE_PATH = `/t/${TABLE}`;

  await choose('Columns setup');
  check('the menu leads to the columns', await waitFor(path, `${TABLE_PATH}/columns`) && await waitFor(() => backLink.isVisible(), true), path());
  await backLink.click();
  check('…and the link there back to the table', await waitFor(path, TABLE_PATH) && await showsRow(), path());
  await choose('Show all tables');
  check('the menu leads to all tables', await waitFor(path, '/') && await waitFor(async () => (await title()) !== tableTitle, true), `${path()} ${await title()}`);
  await choose('Whiteboards');
  check('…and to the whiteboards', await waitFor(path, '/t/board'), path());

  await page.goBack();
  check('back: all tables', await waitFor(path, '/'), path());
  await page.goBack();
  check('back: the table with its rows', await waitFor(title, tableTitle) && await showsRow(), `${path()} ${await title()}`);
  await page.goBack();
  check('back: its columns', await waitFor(() => backLink.isVisible(), true), path());
  await page.goForward();
  check('forward: the table again', await waitFor(path, TABLE_PATH) && await showsRow(), path());

  await client('history.pushState(null, "", a);', `${TABLE_PATH}/${ROW.id}`);
  const crumb = page.locator('.node-breadcrumb').getByText(ROW.name);
  check('a node of it opens', await waitFor(() => crumb.isVisible(), true), path());
  await page.goBack();
  check('back: out of the node', await waitFor(path, TABLE_PATH) && await showsRow(), path());

  check('no page was loaded for any of it', await page.evaluate(() => globalThis.__sameDocument === true) && pageRequests.length === 0, pageRequests.join(' ').slice(0, 300));

  await page.getByRole('button', { name: 'Table menu' }).click();
  const opened = page.context().waitForEvent('page', { timeout: 15_000 }).catch(() => null);
  await page.locator('.table-dropdown').getByText('Columns setup', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  const tab = await opened;
  // (A new tab has no address for a moment.)
  await tab?.waitForURL(/\/columns$/, { waitUntil: 'commit', timeout: 15_000 }).catch(() => {});
  check('Ctrl-click opens a tab, and this page stays', tab !== null && decodeURIComponent(tab.url()).endsWith(`${TABLE_PATH}/columns`) && path() === TABLE_PATH, `${tab?.url()} ${path()}`);
});
