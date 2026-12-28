import { describe, expect, it } from 'vitest';
import type { ApiCustomColumn } from '../../types/table';
import { withColumnAt } from '../../services/columnPlaces';
import { buildHeaderRows, columnLineage, getColumnDepth, intoGroupRefusal, orderColumns, type Column } from './columns';

describe('groups of columns inside groups', () => {
  const stored = (id: string, parent: string | null, is_group = false) => (
    { id, title: id, is_group, parent_ids: parent ? [parent] : [], tree_parent_id: parent ?? 'class' } as unknown as ApiCustomColumn
  );
  const columns = [stored('outer', null, true), stored('inner', 'outer', true), stored('price', 'inner'), stored('name', null), stored('empty', null, true)];

  it('go into each other at any depth, but not into themselves', () => {
    expect(columnLineage(columns, 'price')).toEqual(['price', 'inner', 'outer']);
    expect(intoGroupRefusal(columns, 'empty', 'inner')).toBeNull();
    expect(intoGroupRefusal(columns, 'inner', 'empty')).toBeNull();
    expect(intoGroupRefusal(columns, 'outer', 'inner')).toBeTruthy();
    expect(intoGroupRefusal(columns, 'outer', 'outer')).toBeTruthy();
    const moved = withColumnAt(columns, 'outer', { treeParentId: 'empty', groupId: 'empty', afterId: '', beforeId: '' });
    expect(columnLineage(moved, 'price')).toEqual(['price', 'inner', 'outer', 'empty']);
  });

  const shown = (id: string, subColumns?: Column[]) => ({ id, label: id, width: 100, minWidth: 60, isGroup: Boolean(subColumns), ...(subColumns ? { subColumns } : {}) }) as Column;
  const tree = [shown('outer', [shown('inner', [shown('price'), shown('cost')]), shown('size')]), shown('name')];

  it('have a header row for each level, over the columns in sight', () => {
    const header = buildHeaderRows(tree, getColumnDepth(tree), new Set(['cost'])).map((row) => row.map((cell) => `${cell.column.id}:${cell.colSpan}x${cell.rowSpan}`).join(' '));
    expect(header).toEqual(['outer:2x1 name:1x3', 'inner:1x1 size:1x2', 'price:1x1']);
  });

  it('stand where the first of their columns is listed, with their columns ordered inside', () => {
    const ordered = orderColumns(tree, ['name', 'size', 'cost', 'price']);
    expect(ordered.map((column) => column.id)).toEqual(['name', 'outer']);
    expect(ordered[1].subColumns?.map((column) => column.id)).toEqual(['size', 'inner']);
  });
});
