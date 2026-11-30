#!/usr/bin/env node
/**
 * Upserts the hardcoded classes (services/hardcodedClasses.ts) into Structable's `classes`
 * table, with their superclasses. Safe to re-run.
 *
 *   npm run classes:sync [-- --api <url>]
 */

import { fileURLToPath } from 'url';
import { patchCell, setSuperclasses, upsertClass, upsertColumn } from '../../fe/utils/structable-api.ts';
import { CLASS_ICON_COLUMN_ID, CLASSES_TABLE_ID, HARDCODED_CLASSES } from '../services/hardcodedClasses.ts';

export async function syncHardcodedClasses(apiBase) {
  // All classes first: a superclass must exist before it can be referenced.
  for (const { id, name, color } of HARDCODED_CLASSES) {
    await upsertClass(apiBase, { id, name, color });
  }
  for (const { id, superclassIds } of HARDCODED_CLASSES) {
    await setSuperclasses(apiBase, id, superclassIds);
  }
  await upsertColumn(apiBase, CLASSES_TABLE_ID, CLASS_ICON_COLUMN_ID, {
    title: 'Icon',
    description: 'Emoji shown on the handle of nodes of this class; subclasses without one inherit it',
    types: ['text'],
    position_after: 'full_name',
  });
  for (const { id, icon } of HARDCODED_CLASSES) {
    await patchCell(apiBase, CLASSES_TABLE_ID, id, CLASS_ICON_COLUMN_ID, icon);
  }
  console.log(`✓ Synced ${HARDCODED_CLASSES.length} hardcoded classes`);
}

export function apiBaseFromArgs(argv) {
  const index = argv.indexOf('--api');
  const apiBase = index >= 0 ? argv[index + 1] : process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  return apiBase.replace(/\/$/, '');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncHardcodedClasses(apiBaseFromArgs(process.argv.slice(2))).catch((error) => {
    console.error(`✗ ${error.message}`);
    process.exit(1);
  });
}
