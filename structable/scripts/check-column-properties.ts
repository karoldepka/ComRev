/** Checks what the column properties dialog saves, one setting per change: npx tsx scripts/check-column-properties.ts */
import assert from 'node:assert/strict';
import { columnPropertyChanges } from '../components/tree-table/columnProperties';
import { overlayColumns } from '../services/queuedOverlay';
import type { QueuedChange } from '../services/syncClient';
import { COLUMNS_SCOPE, type ApiCustomColumn } from '../types/table';

const licenses = { id: 'licenses', title: 'Licenses', types: ['reference', 'array'], data_types: ['text'], ref_class_ids: ['license'] } as unknown as ApiCustomColumn;

assert.deepEqual(columnPropertyChanges(licenses, { source_path: null }), [], 'nothing changed: nothing saved');
assert.deepEqual(columnPropertyChanges(licenses, { source_path: null, refClassIds: ['license'] }), [], 'the same classes: nothing saved');
assert.deepEqual(
  columnPropertyChanges(licenses, { source_path: null, refClassIds: ['license', 'open_license'] }),
  [['ref_class_ids', ['license', 'open_license']]],
  'other classes: only that setting',
);
assert.deepEqual(columnPropertyChanges(licenses, { source_path: null, refClassIds: [] }), [['ref_class_ids', []]], 'none: any node');

// Shown at once, before the server has it.
const change = { kind: 'patch_cell', data: { table_id: COLUMNS_SCOPE, row_id: 'licenses', col_id: 'ref_class_ids', value: ['open_license'] } } as unknown as QueuedChange;
const [shown] = overlayColumns([licenses], 'products', [change]);
assert.deepEqual(shown.ref_class_ids, ['open_license']);

console.log('column properties: all checks passed');
