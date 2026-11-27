#!/usr/bin/env node
/**
 * Moves the mcon mantras between Structable and the app's bundled snapshot.
 *
 * Mantras are edited in the Structable UI (table `mcon`, page /t/mcon), which
 * stores them in Supabase/Neon through backend_rs. The app loads them live in
 * dev builds; utils/slides/mcon.snapshot.json is what it shows when backend_rs
 * is unreachable (always the case for the deployed site).
 *
 *   pull   Structable → snapshot. `npm run deploy` runs this first, so a deploy
 *          ships the current mantras. --best-effort: on failure, warn and keep
 *          the existing snapshot instead of exiting non-zero.
 *   push   snapshot → Structable. Seeds a new or nuked table, adding only rows
 *          whose id is missing, so it never overwrites edits made in Structable.
 *
 * --api <url>   backend_rs REST base (default: $EXPO_PUBLIC_STRUCTABLE_API_BASE,
 *               else http://localhost:3001)
 */

import { Command } from 'commander';
import { readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  LOCAL_STRUCTABLE_API_BASE,
  createTable,
  fetchAllRows,
  upsertColumn,
  upsertRows,
} from '../utils/structable-api.ts';
import { MCON_COLUMNS, MCON_ROW_SORT, MCON_TABLE_ID, toMconRow } from '../utils/slides/mcon-rows.ts';

const SNAPSHOT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'utils', 'slides', 'mcon.snapshot.json');

const TABLE_DESCRIPTION =
  'Mantras for the fe /mcon slideshow, shown in row order (reorder with Move up/down). Mantra text is the Full Name; ' +
  'Examples is the caption under it. Snapshot for offline/deployed builds: npm run mcon:pull (in fe/).';

const PULL_TIMEOUT_MS = 30_000;

function readSnapshot() {
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
}

async function pull(apiBase) {
  // Bounded, so a hung backend_rs can't stall `npm run deploy`.
  const signal = AbortSignal.timeout(PULL_TIMEOUT_MS);
  const rows = (await fetchAllRows(apiBase, MCON_TABLE_ID, { sort: MCON_ROW_SORT, signal }))
    .map(toMconRow)
    .filter((row) => row !== null);
  if (rows.length === 0) {
    throw new Error(`Structable table ${MCON_TABLE_ID} has no rows; keeping the snapshot (run push to seed the table).`);
  }
  if (JSON.stringify(rows) === JSON.stringify(readSnapshot().rows)) {
    console.log(`✓ Snapshot already matches Structable (${rows.length} mantras).`);
    return;
  }
  const snapshot = { tableId: MCON_TABLE_ID, exportedAt: new Date().toISOString(), rows };
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`✓ Wrote ${rows.length} mantras to ${SNAPSHOT_PATH}`);
}

async function push(apiBase) {
  const { rows } = readSnapshot();
  await createTable(apiBase, { id: MCON_TABLE_ID, title: 'Mantras', description: TABLE_DESCRIPTION });

  const existingIds = new Set((await fetchAllRows(apiBase, MCON_TABLE_ID)).map((row) => row.id));
  const missingRows = rows.filter((row) => !existingIds.has(row.id));
  // One row per request: backend_rs stamps all rows of a request with the
  // same when_created, which orders the rows that have no manual position yet.
  for (const [index, row] of missingRows.entries()) {
    await upsertRows(apiBase, MCON_TABLE_ID, [row]);
    if ((index + 1) % 25 === 0 || index + 1 === missingRows.length) {
      console.log(`  added ${index + 1}/${missingRows.length}`);
    }
  }

  // backend_rs auto-creates the columns from the rows; give them titles and the display order.
  for (const [index, column] of MCON_COLUMNS.entries()) {
    await upsertColumn(apiBase, MCON_TABLE_ID, column.id, {
      title: column.title,
      description: column.description || undefined,
      position_after: MCON_COLUMNS[index - 1]?.id ?? 'full_name',
      position_before: MCON_COLUMNS[index + 1]?.id ?? null,
      types: ['text'],
    });
  }
  console.log(
    `✓ Structable table ${MCON_TABLE_ID}: ${missingRows.length} rows added, ${rows.length - missingRows.length} already there.`,
  );
}

const program = new Command()
  .name('mcon-structable')
  .option('--api <url>', 'backend_rs REST base', process.env.EXPO_PUBLIC_STRUCTABLE_API_BASE || LOCAL_STRUCTABLE_API_BASE);

program
  .command('pull')
  .description('Structable table mcon → utils/slides/mcon.snapshot.json')
  .option('--best-effort', 'on failure, warn and keep the existing snapshot')
  .action(async ({ bestEffort }) => {
    try {
      await pull(program.opts().api);
    } catch (error) {
      if (!bestEffort) throw error;
      console.warn(`⚠ mcon:pull failed, so this build ships the existing (possibly stale) snapshot: ${error.message}`);
    }
  });

program
  .command('push')
  .description('utils/slides/mcon.snapshot.json → Structable table mcon (adds missing rows only)')
  .action(() => push(program.opts().api));

program.parseAsync().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
