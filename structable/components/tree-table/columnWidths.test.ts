import { describe, expect, it } from 'vitest';
import { shownColumnWidth, TOUCH_COLUMN_MIN_WIDTH, TOUCH_TREE_COLUMN_MIN_WIDTH } from './columnWidths';

describe('shownColumnWidth', () => {
  it('keeps the stored width off touch layouts', () => {
    expect(shownColumnWidth(80, true, false)).toBe(80);
    expect(shownColumnWidth(80, false, false)).toBe(80);
  });

  it('floors narrow columns on touch layouts, the tree column wider', () => {
    expect(shownColumnWidth(80, true, true)).toBe(TOUCH_TREE_COLUMN_MIN_WIDTH);
    expect(shownColumnWidth(80, false, true)).toBe(TOUCH_COLUMN_MIN_WIDTH);
  });

  it('keeps wider stored widths on touch layouts', () => {
    expect(shownColumnWidth(300, true, true)).toBe(300);
    expect(shownColumnWidth(200, false, true)).toBe(200);
  });
});
