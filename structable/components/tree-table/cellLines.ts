import type { CSSProperties } from 'react';

/** Max wrapped lines a cell shows (the editor still shows everything); 0 = no limit. */
export const MAX_CELL_LINES_OPTIONS = [1, 2, 3, 4, 6, 8, 12, 0];

/** About the previous fixed 10rem cap at the table's text size. */
export const DEFAULT_MAX_CELL_LINES = 8;

/**
 * Sets --cell-max-height (read by .cell-clamp); `lh` makes the cut fall between lines. A cell with a picture may
 * be taller (else the picture's lower part, and its corner, are cut off below the text), and as tall as a picture
 * resized by hand needs, unless fewer lines than usual were asked for.
 */
export function cellMaxHeightStyle(maxLines: number): CSSProperties {
  const limit = maxLines > 0 ? `calc(${maxLines} * 1lh)` : 'none';
  const compact = maxLines > 0 && maxLines < DEFAULT_MAX_CELL_LINES;
  return {
    '--cell-max-height': limit,
    '--cell-max-height-picture': compact || maxLines === 0 ? limit : `calc(${maxLines} * 1lh + 10rem)`,
    '--cell-max-height-resized-picture': compact ? limit : 'none',
  } as CSSProperties;
}
