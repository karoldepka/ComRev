#!/usr/bin/env node
/**
 * Writes data/snapshots/tables.json, bundled into the app: what a deploy without a reachable backend
 * shows for the named tables (see services/offlineReads.ts).
 *
 *   npm run snapshot -- mcon [more table ids] [--api <url>]
 *
 * --api defaults to $NEXT_PUBLIC_API_URL, else http://localhost:3001.
 * The file ships in the public JS bundle, so it holds only the named tables
 * (metadata, columns, rows, row classes, their hidden-column prefs) and never
 * remarks or flags, which are global and may be private.
 */

import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const SNAPSHOT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'snapshots', 'tables.json');
/** backend_rs clamps per_page to this. */
const MAX_ROWS_PER_PAGE = 200;
const REQUEST_TIMEOUT_MS = 30_000;

function parseArgs(argv) {
  const tableIds = [];
  let apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--api') apiBase = argv[++index];
    else tableIds.push(argv[index]);
  }
  if (tableIds.length === 0) throw new Error('Usage: npm run snapshot -- <table id> [more table ids] [--api <url>]');
  return { tableIds, apiBase: apiBase.replace(/\/$/, '') };
}

async function getJson(apiBase, path) {
  const url = `${apiBase}${path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

/** All rows in the table's manual order (what Structable shows by default). */
async function fetchAllRows(apiBase, tableId) {
  const rows = [];
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({ page: String(page), per_page: String(MAX_ROWS_PER_PAGE), sort: 'position:asc' });
    const body = await getJson(apiBase, `/tables/${encodeURIComponent(tableId)}/data-rows?${params}`);
    rows.push(...body.data);
    if (body.data.length < MAX_ROWS_PER_PAGE || rows.length >= body.total) return rows;
  }
}

async function snapshotTable(apiBase, tableId, allTables, allHiddenColumns) {
  const table = allTables.find((candidate) => candidate.id === tableId);
  if (!table) throw new Error(`Table ${tableId} not found at ${apiBase}`);
  const encodedId = encodeURIComponent(tableId);
  const [columns, rows, rowClasses] = await Promise.all([
    getJson(apiBase, `/tables/${encodedId}/custom-columns`),
    fetchAllRows(apiBase, tableId),
    getJson(apiBase, `/tables/${encodedId}/row-classes`),
  ]);
  const columnIds = new Set([...columns.map((column) => column.id), ...rows.flatMap((row) => Object.keys(row))]);
  const hiddenColumns = allHiddenColumns.filter((hidden) => columnIds.has(hidden.column_id));
  console.log(`  ${tableId}: ${rows.length} rows, ${columns.length} columns`);
  return { table, columns, rows, rowClasses, hiddenColumns };
}

async function main() {
  const { tableIds, apiBase } = parseArgs(process.argv.slice(2));
  const [allTables, allHiddenColumns] = await Promise.all([
    getJson(apiBase, '/tables'),
    getJson(apiBase, '/hidden-columns'),
  ]);
  const tables = {};
  for (const tableId of tableIds) {
    tables[tableId] = await snapshotTable(apiBase, tableId, allTables, allHiddenColumns);
  }
  mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true });
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify({ exportedAt: new Date().toISOString(), tables }, null, 2)}\n`);
  console.log(`✓ Wrote ${SNAPSHOT_PATH}`);
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
