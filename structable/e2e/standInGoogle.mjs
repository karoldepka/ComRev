// A stand-in for Google Sheets, for the checks' own server (localServer.mjs): one spreadsheet, kept as Google does as far
// as the server asks (backend_rs/src/google_sheets; its own tests have a stricter one, tests.rs). Its key is made anew at
// every start. GET /tabs is the checks' own: what the sheet has now.
import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';

export const SPREADSHEET = '1Test_Claude_Spreadsheet_0123456789';
const EMAIL = 'sheets@example.iam.gserviceaccount.com';

/** Applies one request of a batch to the tabs (Map: id → { title, size, notes, cells }). */
function apply(tabs, request) {
  const [[kind, body]] = Object.entries(request);
  if (kind === 'addSheet') {
    const { sheetId, title, gridProperties } = body.properties;
    if ([...tabs].some(([id, tab]) => id === sheetId || tab.title === title)) throw new Error(`A sheet with the name "${title}" already exists`);
    tabs.set(sheetId, { title, size: gridProperties, notes: [], cells: [] });
    return;
  }
  const place = {
    createDeveloperMetadata: () => body.developerMetadata.location,
    deleteDeveloperMetadata: () => body.dataFilter.developerMetadataLookup.metadataLocation,
    updateSheetProperties: () => body.properties,
  }[kind]?.() ?? body.range;
  const tab = tabs.get(place?.sheetId);
  if (!tab) throw new Error(`No grid with this id, or an unknown request: ${kind}`);
  if (kind === 'createDeveloperMetadata') tab.notes.push(body.developerMetadata);
  else if (kind === 'deleteDeveloperMetadata') tab.notes = tab.notes.filter((note) => note.metadataKey !== body.dataFilter.developerMetadataLookup.metadataKey);
  else if (kind === 'repeatCell' && body.fields === 'note') tab.cellNotes = {};
  else if (kind === 'updateSheetProperties') tab.size = { ...tab.size, ...body.properties.gridProperties };
  else if (kind === 'updateCells') {
    for (let row = place.startRowIndex; row < place.endRowIndex; row += 1) {
      tab.cells[row] ??= [];
      for (let column = place.startColumnIndex ?? 0; column < (place.endColumnIndex ?? tab.size.columnCount); column += 1) {
        const sent = body.rows?.[row - place.startRowIndex]?.values?.[column - (place.startColumnIndex ?? 0)];
        if (body.fields === 'note') tab.cellNotes = { ...tab.cellNotes, [`${row}:${column}`]: sent?.note };
        else tab.cells[row][column] = Object.values(sent?.userEnteredValue ?? {})[0] ?? '';
      }
    }
  }
}

function answer(tabs, path, asked) {
  if (path === '/token') return { access_token: 'a token', expires_in: 3599, token_type: 'Bearer' };
  if (path === '/tabs') return [...tabs.values()].map(({ title, cells, cellNotes = {} }) => ({ title, notes: Object.values(cellNotes).filter(Boolean), rows: [...cells].map((row) => row ?? []).filter((row) => row.some((cell) => cell !== '')) }));
  const sheet = `/v4/spreadsheets/${SPREADSHEET}`;
  if (path === sheet) {
    const sheets = [...tabs].map(([sheetId, { title, size, notes }]) => ({ properties: { sheetId, title, gridProperties: size }, developerMetadata: notes }));
    return { properties: { timeZone: 'Europe/Warsaw' }, sheets };
  }
  if (path === `${sheet}/values:batchGetByDataFilter`) {
    const values = [...(tabs.get(asked.dataFilters[0].gridRange.sheetId)?.cells ?? [])].map((row) => row ?? []);
    return { valueRanges: [{ valueRange: { majorDimension: 'ROWS', values } }] };
  }
  if (path === `${sheet}:getByDataFilter`) {
    const { cells = [], cellNotes = {} } = tabs.get(asked.dataFilters[0].gridRange.sheetId) ?? {};
    const rowData = [...cells].map((row, at) => ({ values: [...(row ?? [])].map((_, column) => ({ note: cellNotes[`${at}:${column}`] })) }));
    return { sheets: [{ data: [{ rowData }] }] };
  }
  if (path === `${sheet}:batchUpdate`) {
    for (const request of asked.requests) apply(tabs, request);
    return { replies: [] };
  }
  return null;
}

/** Starts it: { address, env (what makes a server use it), stop }. */
export async function startGoogle(port) {
  const tabs = new Map([[0, { title: 'Budget', size: { rowCount: 1000, columnCount: 26 }, notes: [], cells: [['mine']] }]]);
  const server = http.createServer(async (request, response) => {
    const reply = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      let said = '';
      for await (const part of request) said += part;
      const { pathname } = new URL(request.url, 'http://localhost');
      const answered = answer(tabs, pathname, said.startsWith('{') ? JSON.parse(said) : null);
      if (answered) reply(200, answered);
      else reply(404, { error: { code: 404, message: 'Requested entity was not found.' } });
    } catch (error) {
      reply(400, { error: { code: 400, message: error.message } });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${port}`;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = {
    type: 'service_account', client_email: EMAIL, private_key_id: 'browser-checks', token_uri: `${address}/token`,
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  return {
    address,
    env: { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify(key), GOOGLE_SHEETS_API: address },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
