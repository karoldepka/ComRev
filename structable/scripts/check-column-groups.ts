/** Checks groups of columns inside groups: npx tsx scripts/check-column-groups.ts */
import assert from 'node:assert/strict';
import { buildHeaderRows, columnLineage, getColumnDepth, intoGroupRefusal, orderColumns, withColumnMoved, type Column } from '../components/tree-table/columns';
import type { ApiCustomColumn } from '../types/table';

const stored = (id: string, parent: string | null, is_group = false) => (
  { id, title: id, is_group, parent_ids: parent ? [parent] : [], tree_parent_id: parent ?? 'class' } as unknown as ApiCustomColumn
);
const columns = [stored('outer', null, true), stored('inner', 'outer', true), stored('price', 'inner'), stored('name', null), stored('empty', null, true)];

assert.deepEqual(columnLineage(columns, 'price'), ['price', 'inner', 'outer']);
assert.equal(intoGroupRefusal(columns, 'empty', 'inner'), null, 'a group goes into a group, at any depth');
assert.equal(intoGroupRefusal(columns, 'inner', 'empty'), null);
assert.ok(intoGroupRefusal(columns, 'outer', 'inner'), 'not into a group inside it');
assert.ok(intoGroupRefusal(columns, 'outer', 'outer'), 'not into itself');
assert.deepEqual(columnLineage(withColumnMoved(columns, 'outer', 'empty', 'empty'), 'price'), ['price', 'inner', 'outer', 'empty']);

const shown = (id: string, subColumns?: Column[]) => ({ id, label: id, width: 100, minWidth: 60, isGroup: Boolean(subColumns), ...(subColumns ? { subColumns } : {}) }) as Column;
const tree = [shown('outer', [shown('inner', [shown('price'), shown('cost')]), shown('size')]), shown('name')];
const depth = getColumnDepth(tree);
const header = buildHeaderRows(tree, depth, new Set(['cost'])).map((row) => row.map((cell) => `${cell.column.id}:${cell.colSpan}x${cell.rowSpan}`).join(' '));
assert.deepEqual(header, ['outer:2x1 name:1x3', 'inner:1x1 size:1x2', 'price:1x1']);

// A group stands where the first of its columns is listed; its columns are ordered inside it.
const ordered = orderColumns(tree, ['name', 'size', 'cost', 'price']);
assert.deepEqual(ordered.map((column) => column.id), ['name', 'outer']);
assert.deepEqual(ordered[1].subColumns?.map((column) => column.id), ['size', 'inner']);

console.log('column group checks passed');
