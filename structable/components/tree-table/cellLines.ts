import type { CSSProperties } from 'react';

/** Max wrapped lines a cell shows (the editor still shows everything); 0 = no limit. */
export const MAX_CELL_LINES_OPTIONS = [1, 2, 3, 4, 6, 8, 12, 0];

/** About the previous fixed 10rem cap at the table's text size. */
export const DEFAULT_MAX_CELL_LINES = 8;

/** Sets --cell-max-height (read by .cell-clamp); `lh` makes the cut fall between lines. */
export function cellMaxHeightStyle(maxLines: number): CSSProperties {
  return { '--cell-max-height': maxLines > 0 ? `calc(${maxLines} * 1lh)` : 'none' } as CSSProperties;
}
