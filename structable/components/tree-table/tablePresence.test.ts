import { describe, expect, it } from 'vitest';
import { cellIdsToSend, cellOfKey, cellsReceived, othersCursorsCss } from './tablePresence';

describe('others’ cursors in a table', () => {
  it('reads a cell key as its node and column, wherever the node shows', () => {
    expect(cellOfKey('cell:parent/node_1:price')).toEqual({ rowId: 'node_1', colId: 'price' });
    expect(cellOfKey('cell:node_1:full_name')).toEqual({ rowId: 'node_1', colId: 'full_name' });
    expect(cellOfKey('header:price:0')).toBeNull();
  });

  it('sends the cursor’s cell first, each cell once', () => {
    expect(cellIdsToSend({ rowId: 'a', colId: 'x' }, [{ rowId: 'b', colId: 'x' }, { rowId: 'a', colId: 'x' }]))
      .toEqual(['cell:a:x', 'cell:b:x']);
    expect(cellIdsToSend(null, [])).toEqual([]);
  });

  it('takes only cells with safe ids from others (a board’s ids or anything odd are left out)', () => {
    expect(cellsReceived(['cell:a:x', 'element_7', 'cell:a"]{}:x', 'cell:a:x:y'])).toEqual([{ rowId: 'a', colId: 'x' }]);
  });

  it('frames the cursor in their colour with their name, tints their selection, and lets nothing else into the CSS', () => {
    const css = othersCursorsCss([{
      sessionId: 's', name: 'Ann</style>"\\', color: 'red}body{display:none', cursor: { rowId: 'a', colId: 'x' },
      cells: [{ rowId: 'a', colId: 'x' }, { rowId: 'b', colId: 'x' }],
    }]);
    expect(css).toContain('[data-path-key$="/a"]) > td[data-col="x"]{box-shadow:inset 0 0 0 2px #6366f1}');
    expect(css).toContain('content:"Ann/style\\""');
    expect(css).toContain('[data-path-key="b"]');
    expect(css).not.toContain('display:none');
    expect(css).not.toContain('</style>');
  });
});
