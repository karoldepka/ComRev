#!/usr/bin/env node
/**
 * Upserts the hardcoded classes (services/hardcodedClasses.ts) into Structable's `classes`
 * table, with their superclasses. Safe to re-run.
 *
 *   npm run classes:sync [-- --api <url>]
 */

import { fileURLToPath } from 'url';
import { setSuperclasses, upsertClass } from '../../fe/utils/structable-api.ts';
import { HARDCODED_CLASSES } from '../services/hardcodedClasses.ts';

export async function syncHardcodedClasses(apiBase) {
  // All classes first: a superclass must exist before it can be referenced.
  for (const { id, name, color } of HARDCODED_CLASSES) {
    await upsertClass(apiBase, { id, name, color });
  }
  for (const { id, superclassIds } of HARDCODED_CLASSES) {
    await setSuperclasses(apiBase, id, superclassIds);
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
