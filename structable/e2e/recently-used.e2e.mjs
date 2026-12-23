// "Recently used" (components/tree-table/recentNodes.ts): the search (Ctrl+Alt+F) lists, before anything is typed, the
// nodes opened or edited last, newest first; Enter goes to the first one. Typing shows the matches instead.
// The pages here are signed out, so the list is by When Last Touched. A signed-in user's own list comes from the device's
// kept operations and the server's log (services/recentlyUsed.ts): both are asked here directly.
import { BACKEND, e2e, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const nodes = ['older', 'newer', 'child'].map((word) => ({ id: `__Test_Claude_ru${stamp}${word}`, name: `__Test_Claude_ru_${stamp}_${word}` }));
const [older, newer, child] = nodes;

await e2e('recently used', async ({ page, check, client, cleanup, waitFor, synced }) => {
  cleanup(async () => { for (const { id } of [child, newer, older]) await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id }); });
  // Times of their own (a little in the past), so what is newest does not hang on which request came first.
  const now = Date.now();
  const at = (secondsAgo) => new Date(now - secondsAgo * 1000).toISOString();
  await client(`for (const { id, name, when } of a.rows) await c.createRow(a.t, id, { full_name: name, when_created: when, when_last_modified: when });`, {
    t: TABLE, rows: [{ ...child, when: at(30) }, { ...older, when: at(20) }, { ...newer, when: at(10) }],
  });
  await synced();
  await page.reload();
  const nameCell = (name) => page.locator('[data-key$=":full_name"]').filter({ hasText: name });
  await nameCell(older.name).first().waitFor();

  const dialog = page.locator('.global-search-dialog');
  const openSearch = async () => {
    await page.keyboard.press('Control+Alt+KeyF');
    await dialog.waitFor();
  };
  const listed = async () => (await dialog.locator('[role="group"][aria-label="Recently used"] [role="option"]').allInnerTexts())
    .filter((text) => text.includes(stamp)).map((text) => nodes.find(({ name }) => text.includes(name))?.name);

  await openSearch();
  check('the search lists the recently used, the newest first', await waitFor(async () => (await listed()).join(), [newer, older, child].map(({ name }) => name).join()), String(await listed()));
  check('…with when', /just now|min ago/.test(await dialog.getByRole('option').filter({ hasText: newer.name }).innerText()));
  await page.keyboard.type(child.name);
  check('typing shows the matches instead', await waitFor(async () => (await dialog.getByRole('group', { name: 'Recently used' }).count()) === 0
    && (await dialog.getByRole('group', { name: 'Displayed Rows' }).getByRole('option').count()) === 1, true));
  await page.keyboard.press('Control+KeyA');
  await page.keyboard.press('Backspace');
  check('…and an emptied box the recently used again', await waitFor(async () => (await listed()).length, 3));
  await dialog.getByRole('option').filter({ hasText: older.name }).click();
  check('choosing one closes the search', await waitFor(() => dialog.isVisible(), false));
  check('…the cursor on it, where the table shows it', await waitFor(() => nameCell(older.name).first().evaluate((cell) => cell.classList.contains('cell-selected')), true));

  // Opening a node makes it the newest; the node the user is in is not listed.
  await page.goto(`${SITE}/t/${TABLE}/${child.id}`);
  await page.waitForFunction(() => globalThis.__structableSyncClient?.client);
  await synced();
  await openSearch();
  check('the open node is left out', await waitFor(async () => (await listed()).join(), [newer, older].map(({ name }) => name).join()), String(await listed()));
  await page.keyboard.press('Enter');
  check('Enter opens the first one', await waitFor(async () => page.url().includes(newer.id), true), page.url());
  await openSearch();
  check('…and the node opened before is now the newest', await waitFor(async () => (await listed())[0], child.name), String(await listed()));

  // What was opened or edited, by the logs a signed-in user's list is made from.
  await synced();
  const ownIds = (uses) => uses.map((used) => used.row_id).filter((id) => id.includes(stamp)).join();
  const opened = [newer, child, older].map(({ id }) => id).join();
  const onDevice = () => client('return c.recentlyUsedHere(a.t, 20);', { t: TABLE }).then(ownIds);
  check('this device knows what was used here, the latest first', await waitFor(onDevice, opened), await onDevice());
  if (BACKEND) {
    const fromServer = async () => (await (await page.request.get(`${BACKEND}/recently-used?table_id=${TABLE}&limit=50`)).json());
    check('…and so does the server', await waitFor(async () => ownIds(await fromServer()), opened, { tries: 20, stepMs: 500 }), ownIds(await fromServer()));
    check('…by name', (await fromServer()).find(({ row_id }) => row_id === child.id)?.full_name === child.name);
    await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: child.id });
    await synced();
    const left = [newer, older].map(({ id }) => id).join();
    check('a deleted node is in neither list', await waitFor(onDevice, left) && await waitFor(async () => ownIds(await fromServer()), left, { tries: 20, stepMs: 500 }),
      `${await onDevice()} / ${ownIds(await fromServer())}`);
  }
});
