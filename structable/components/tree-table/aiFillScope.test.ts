import { describe, expect, it } from 'vitest';
import { aiColumnKind, aiColumnsOf, aiFillScope, aiFillScopeText, aiNodeOf, columnTypeOfKind } from './aiFillScope';
import type { Column, TreeRow } from './columns';

const name: Column = { id: 'full_name', label: 'Name', types: ['text'] };
const stars: Column = { id: 'stars', label: 'Stars', types: ['numeric'] };
const done: Column = { id: 'done', label: 'Done', types: ['boolean'] };
const total: Column = { id: 'total', label: 'Total', types: ['numeric'], formula: 'stars * 2' };
const notes: Column = { id: 'notes', label: 'Notes', types: ['text'] };
const treeRow = (rowId: string): TreeRow => ({
  row: { id: rowId, full_name: rowId.toUpperCase() }, rowId, pathKey: rowId, depth: 0, parentId: null, childIds: [], hasChildren: false, isExpanded: false,
});
const rows = [treeRow('a'), treeRow('b'), treeRow('c')];

describe('what the AI fill covers', () => {
  it('fills value columns, not the name or calculated ones', () => {
    expect([name, stars, done, total, notes].map(aiColumnKind)).toEqual([null, 'number', 'yes/no', null, 'text']);
    expect(aiColumnsOf([stars, notes], (id) => (id === 'stars' ? ' GitHub stars ' : undefined)))
      .toEqual([{ id: 'stars', name: 'Stars', kind: 'number', description: 'GitHub stars' }, { id: 'notes', name: 'Notes', kind: 'text' }]);
    expect(columnTypeOfKind('yes/no')).toBe('boolean');
    expect(columnTypeOfKind('date')).toBe('timestamp');
  });

  it('the selected cells’ nodes and columns, else every node shown in every column', () => {
    expect(aiFillScope(['cell:a:stars'], rows, [name, stars, done])).toMatchObject({ selected: false, columns: [name, stars, done] });
    expect(aiFillScope(['cell:a'], rows, [stars]).treeRows).toHaveLength(3);
    const selected = aiFillScope(['cell:a:stars', 'cell:x/c:stars', 'cell:c:done'], rows, [name, stars, done]);
    expect(selected.selected).toBe(true);
    expect(selected.treeRows.map((row) => row.rowId)).toEqual(['a', 'c']);
    expect(selected.columns).toEqual([stars, done]);
    expect(aiFillScope(['cell:a:full_name', 'cell:b:full_name'], rows, [name, stars]).columns).toEqual([name, stars]);
  });

  it('says what it covers in words', () => {
    expect(aiFillScopeText(3, ['Stars', 'Done'], true)).toBe('the 3 selected nodes, in Stars, Done');
    expect(aiFillScopeText(1, ['A', 'B', 'C', 'D', 'E'], false)).toBe('the node, in A, B, C and 2 more');
    expect(aiFillScopeText(2, [], false)).toContain('no column');
  });

  it('gives the model a node’s other cells as text', () => {
    const node = aiNodeOf('a', { id: 'a', full_name: 'Tokio', stars: 28000, notes: '' }, ['Runtimes'], [name, stars, notes],
      (row, column) => String(row[column.id] ?? ''), (row) => String(row['full_name']));
    expect(node).toEqual({ id: 'a', name: 'Tokio', path: ['Runtimes'], known: [{ column: 'Stars', text: '28000' }] });
  });
});
