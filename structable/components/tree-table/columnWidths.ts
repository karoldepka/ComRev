/**
 * How wide an attribute's column is drawn. On touch layouts a column never
 * goes below a readable floor — the tree (name) column wider than the rest —
 * however narrow it was set on a desktop: the table scrolls sideways instead
 * of wrapping every cell word by word. The stored width is untouched, so a
 * wider screen shows it as set.
 */
export const TOUCH_TREE_COLUMN_MIN_WIDTH = 176;
export const TOUCH_COLUMN_MIN_WIDTH = 112;

export function shownColumnWidth(storedWidth: number, isTreeColumn: boolean, touchLayout: boolean): number {
  if (!touchLayout) return storedWidth;
  return Math.max(storedWidth, isTreeColumn ? TOUCH_TREE_COLUMN_MIN_WIDTH : TOUCH_COLUMN_MIN_WIDTH);
}
