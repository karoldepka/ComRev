import { describe, expect, it } from 'vitest';
import { keyToCursor, lineKeys, type Layout } from './useTableSelection';

const rowIds = ['r1', 'r2', 'r3'];
const layout: Layout = {
  hasAddRow: true,
  cols: [{ id: '#' }, { id: 'name' }, { id: 'price' }, { id: 'add' }],
  headerKeys: new Map([['#', 'header:#:0'], ['name', 'header:name:0'], ['price', 'header:price:0'], ['add', 'header:add:0']]),
  rowIds,
  rowIndexById: new Map(rowIds.map((id, index) => [id, index])),
};
const at = (key: string) => keyToCursor(key, layout)!;

describe('a header or a # cell clicked selects its whole line', () => {
  it('a header: the header and every cell of its column', () => {
    const header = at('header:price:0');
    expect(lineKeys('column', header, header, layout, 2)).toEqual(['header:price:0', 'cell:r1:price', 'cell:r2:price', 'cell:r3:price']);
  });

  it('Shift on another header: every column between, whole', () => {
    expect(lineKeys('column', at('header:name:0'), at('header:price:0'), layout, 2)).toHaveLength(8);
  });

  it('a # cell: every cell of its row, not the add-column spare', () => {
    const number = at('cell:r2:#');
    expect(lineKeys('row', number, number, layout, 2)).toEqual(['cell:r2:#', 'cell:r2:name', 'cell:r2:price']);
  });

  it('Shift on another # cell: every row between, whole', () => {
    expect(lineKeys('row', at('cell:r3:#'), at('cell:r1:#'), layout, 2)).toHaveLength(9);
  });

  it('the # header: every cell and header, not the add-column spare', () => {
    const corner = at('header:#:0');
    const keys = lineKeys('all', corner, corner, layout, 2);
    expect(keys).toHaveLength(12);
    expect(keys).toContain('cell:r3:price');
    expect(keys.some((key) => key.endsWith(':add') || key.startsWith('header:add'))).toBe(false);
  });
});
