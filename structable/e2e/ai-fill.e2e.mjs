// AI fill (components/AiFillDialog.tsx, tree-table/useAiFill.ts, services/aiFill): with Ollama played by this test
// (its /api/tags, /api/show, /api/chat answered here), a run inside a zoomed node adds a column and a node, then
// fills each node's empty cells, every value with its note (what it is, its sources, the model); the model's web
// search goes through Structable's server (/web-search, real). Ctrl+Z takes the last node's values back; Stop ends
// a run whose model does not answer. Where a column is required, a new node is looked up first, and added with its value
// or not at all. Unit tests: services/aiFill/aiFill.test.ts, tree-table/aiFillScope.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';

const stamp = runStamp();
const parent = { id: `__Test_Claude_aifp${stamp}`, name: `__Test_Claude_aif_p_${stamp}` };
const children = ['a', 'b'].map((letter) => ({ id: `__Test_Claude_aif${letter}${stamp}`, name: `__Test_Claude_aif_${letter}_${stamp}` }));
const column = `__Test_Claude_aif_col_${stamp}`;
const newColumn = `__Test_Claude_aif_count_${stamp}`;
const newNode = { name: `__Test_Claude_aif_new_${stamp}` };
const known = { name: `__Test_Claude_aif_known_${stamp}` };
const unknown = { name: `__Test_Claude_aif_unknown_${stamp}` };
/** The new nodes the model suggests. */
let suggested = [newNode];
const MODEL = 'qwen3:8b';
const SOURCE = 'https://example.com/source';
const OLLAMA = 'http://localhost:11434';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Private-Network': 'true' };
const answer = (route, body) => route.fulfill({ status: 200, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const reply = (message) => ({
  model: MODEL, created_at: new Date().toISOString(), message: { role: 'assistant', content: '', ...message },
  done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5,
});

/** The model: searches once when it may, then answers in the shape asked for (columns, items or cells). */
function chatAnswer(request) {
  if (request.tools?.length) {
    const searched = request.messages.some((message) => message.role === 'tool');
    return searched
      ? reply({ content: 'I have what I need.' })
      : reply({ tool_calls: [{ function: { name: 'web_search', arguments: { query: 'SQLite license' } } }] });
  }
  const shape = request.format?.properties ?? {};
  if (shape.columns) return reply({ content: JSON.stringify({ columns: [{ name: newColumn, type: 'number', description: 'How many there are' }] }) });
  if (shape.items) return reply({ content: JSON.stringify({ items: suggested.map(({ name }) => ({ name, note: 'It belongs with these', sources: [SOURCE] })) }) });
  if (shape.cells) {
    const asked = request.messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n');
    const node = [...children, newNode, known].find((each) => asked.includes(each.name));
    const columns = shape.cells.items?.properties?.column?.enum ?? [];
    const cells = node ? [
      columns.includes(column) && { column, value: `ai value of ${node.name}`, note: `Found for ${node.name}`, sources: [SOURCE] },
      columns.includes(newColumn) && { column: newColumn, value: '42', note: 'Counted', sources: [SOURCE] },
    ].filter(Boolean) : [];
    return reply({ content: JSON.stringify({ cells }) });
  }
  return reply({ content: '{}' });
}

await e2e('ai fill', async ({ page, check, client, cleanup, waitFor }) => {
  const rowsOnServer = () => client(`
    const read = await c.fetchDataRows(a.t, new URLSearchParams({ q: a.q, per_page: '50' }));
    return read.data.filter((row) => String(row.full_name ?? '').includes(a.q));
  `, { t: TABLE, q: stamp });
  /** The id of the column headed `title`, if shown. */
  const columnIdOf = (title) => page.evaluate((wanted) => {
    const header = [...document.querySelectorAll('th[data-key^="header:"]')].find((cell) => cell.textContent?.includes(wanted));
    return header?.getAttribute('data-key')?.split(':')[1] ?? null;
  }, title);
  cleanup(() => client('await c.deleteCustomColumn(a);', column));
  cleanup(async () => {
    const id = await columnIdOf(newColumn);
    if (id) await client('await c.deleteCustomColumn(a);', id);
  });
  cleanup(async () => { for (const row of await rowsOnServer()) await client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }); });
  await client(`
    await c.createCustomColumn(a.t, { title: a.column, types: ['text'], data_types: ['text'] }, a.column);
    await c.createRow(a.t, a.parent.id, { full_name: a.parent.name });
    for (const child of a.children) {
      await c.createRow(a.t, child.id, { full_name: child.name });
      await c.placeRelationItem(a.t, a.parent.id, 'parent_child', child.id, '', '');
    }
  `, { t: TABLE, column, parent, children });

  let hang = false;
  let releaseHang = () => {};
  const chats = [];
  await page.route(`${OLLAMA}/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const path = new URL(request.url()).pathname;
    if (path === '/api/tags') return answer(route, { models: [{ name: MODEL, model: MODEL, size: 5.2e9, digest: 'test', modified_at: new Date().toISOString(), details: {} }] });
    if (path === '/api/show') return answer(route, { capabilities: ['completion', 'tools', 'thinking'] });
    if (path !== '/api/chat') return route.fulfill({ status: 404, headers: CORS, body: '{}' });
    if (hang) {
      await new Promise((resolve) => { releaseHang = resolve; });
      return answer(route, reply({ content: '{}' })).catch(() => { /* the page stopped waiting: nothing to answer */ });
    }
    const body = JSON.parse(request.postData() ?? '{}');
    chats.push(body);
    return answer(route, chatAnswer(body));
  });
  const webSearches = [];
  page.on('response', (response) => { if (response.url().includes('/web-search?')) webSearches.push(response.status()); });

  const origin = new URL(page.url()).origin;
  // The site reaching this computer (localhost): Chrome asks first where it knows the permission.
  await page.context().grantPermissions(['local-network-access'], { origin }).catch((error) => console.log('(no local-network-access permission:', String(error).slice(0, 120), ')'));
  await page.goto(`${origin}/t/${TABLE}/${parent.id}`);
  const cell = (rowId, columnId) => page.locator(`[data-key="cell:${rowId}:${columnId}"]`).first();
  await cell(children[1].id, 'full_name').waitFor({ timeout: 30_000 });
  await cell(children[0].id, 'full_name').click();

  await page.keyboard.press('Alt+Shift+KeyF');
  const dialog = page.getByRole('dialog', { name: 'AI fill' });
  await dialog.waitFor();
  check('Alt+Shift+F opens the AI fill; the model is ready', await waitFor(() => dialog.locator('.ai-fill-model-status').innerText(), 'ready'),
    await dialog.locator('.ai-fill-model-status').innerText());
  check('…it fills the nodes shown', (await dialog.innerText()).includes('the 2 shown nodes'), (await dialog.innerText()).slice(0, 300));
  await dialog.getByLabel('Add columns').check();
  await dialog.getByLabel('How many columns').fill('1');
  await dialog.getByLabel('Add rows').check();
  await dialog.getByLabel('How many rows').fill('1');
  await dialog.getByRole('button', { name: 'Start' }).click();

  const summary = dialog.locator('.ai-fill-summary');
  // Not the ✕ (also "Close"): the button under the run's log.
  const closeButton = dialog.locator('.dialog-actions').getByRole('button', { name: 'Close' });
  const summaryText = () => summary.innerText().catch(() => '');
  check('the run adds a column and a node, then fills 2 cells of each of the 3 nodes',
    await waitFor(async () => (await summaryText()).includes('6 cells filled, 1 column added, 1 node added'), true, { tries: 120, stepMs: 500 }),
    `${await summaryText()} | ${await dialog.locator('.ai-fill-log').innerText().catch(() => '')}`);
  check('…its model searched the web through the server', webSearches.length >= 1 && webSearches.every((status) => status === 200), JSON.stringify(webSearches));
  check('…and was asked with the tools, then for JSON', chats.some((chat) => chat.tools?.some((tool) => tool.function?.name === 'web_search'))
    && chats.some((chat) => chat.format));
  await closeButton.click();

  const countId = await columnIdOf(newColumn);
  check('the new column is in the view', countId !== null);
  const byName = async () => Object.fromEntries((await rowsOnServer()).map((row) => [row.full_name, row]));
  const filledOnServer = async () => {
    const rows = await byName();
    return [...children, newNode].every((node) => rows[node.name]?.[column] === `ai value of ${node.name}` && rows[node.name]?.[countId] === 42);
  };
  check('every node’s cells are on the server', await waitFor(filledOnServer, true, { tries: 30, stepMs: 1000 }), JSON.stringify(await byName()).slice(0, 600));
  const rows = await byName();
  const note = String(rows[children[0].name]?.[`${column}__value_note`] ?? '');
  check('…each value with its note: what it is, its sources, the model', note.includes(`Found for ${children[0].name}`) && note.includes(SOURCE) && note.includes(`Filled by AI (${MODEL})`), note);
  const added = rows[newNode.name];
  check('the new node is inside the zoomed node, with a note on its name', Boolean(added)
    && String(added[`full_name__value_note`] ?? '').includes('It belongs with these'), JSON.stringify(added ?? null).slice(0, 300));
  check('…shown there', await cell(added?.id ?? '-', 'full_name').isVisible().catch(() => false));

  await cell(children[0].id, 'full_name').click();
  await page.keyboard.press('Control+KeyZ');
  const shownText = (rowId, columnId) => cell(rowId, columnId).innerText().then((text) => text.trim(), () => '(not shown)');
  check('Ctrl+Z takes back the last node’s values', await waitFor(() => shownText(added?.id ?? '-', column), ''), await shownText(added?.id ?? '-', column));
  check('…only its', (await shownText(children[1].id, column)).includes(`ai value of ${children[1].name}`), await shownText(children[1].id, column));

  await client("await c.setColumnSetting(a.column, 'required', true, a.t);", { t: TABLE, column });
  suggested = [known, unknown];
  await page.keyboard.press('Alt+Shift+KeyF');
  await dialog.getByLabel('Add columns').uncheck();
  await dialog.getByLabel('Fill cells').uncheck();
  await dialog.getByLabel('How many rows').fill('2');
  await waitFor(() => dialog.locator('.ai-fill-model-status').innerText(), 'ready');
  await dialog.getByRole('button', { name: 'Start' }).click();
  check('where a value is required, only the node it is found for is added', await waitFor(async () => (await summaryText()).includes('1 cell filled, 1 node added'), true, { tries: 120, stepMs: 500 }), await summaryText());
  const logText = await dialog.locator('.ai-fill-log').innerText();
  check('…and the log says why the other is not', logText.includes(`“${unknown.name}” not added: found no ${column}`), logText);
  await closeButton.click();
  check('…it has its value from the start', await waitFor(async () => (await byName())[known.name]?.[column], `ai value of ${known.name}`, { tries: 30, stepMs: 1000 })
    && !(unknown.name in await byName()), JSON.stringify(Object.keys(await byName())));
  await dialog.waitFor({ state: 'hidden' });

  hang = true;
  await page.keyboard.press('Alt+Shift+KeyF');
  await dialog.getByLabel('Fill cells').check();
  await dialog.getByLabel('Add rows').uncheck();
  await waitFor(() => dialog.locator('.ai-fill-model-status').innerText(), 'ready');
  await dialog.getByRole('button', { name: 'Start' }).click();
  await dialog.getByRole('button', { name: 'Stop' }).click();
  check('Stop ends a run whose model does not answer', await waitFor(async () => (await summaryText()).startsWith('Stopped after'), true, { tries: 40, stepMs: 250 }),
    await summaryText());
  releaseHang();
  await closeButton.click();
});
