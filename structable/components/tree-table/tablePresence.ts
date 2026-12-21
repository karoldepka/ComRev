/**
 * Others' cursors in a table (Google Sheets' coloured cells): which cells each one has selected, sent as presence
 * (services/presence.ts) and shown by a stylesheet, so no row renders again when someone moves. Pure: tested in
 * tablePresence.test.ts. What others send is checked before it goes into CSS (ids, colour, name).
 */

export type CellAt = { rowId: string; colId: string };

/** Someone else's cursor (first cell) and selection in this table. */
export type TableCursor = { sessionId: string; name: string; color: string; cursor: CellAt; cells: CellAt[] };

const CELL_PREFIX = 'cell:';
/** No more of someone's selected cells are sent (the server keeps 500 too): a whole column of a big table is enough as its first ones. */
const MAX_CELLS_SENT = 200;
const SAFE_ID = /^[\w-]{1,200}$/;
const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;
const FALLBACK_COLOR = '#6366f1';

/** A table cell key (`cell:<path of ids>:<column>`) as the node and column it is: the same on every device. */
export function cellOfKey(key: string): CellAt | null {
  if (!key.startsWith(CELL_PREFIX)) return null;
  const rest = key.slice(CELL_PREFIX.length);
  const split = rest.lastIndexOf(':');
  if (split < 0) return null;
  const path = rest.slice(0, split);
  return { rowId: path.slice(path.lastIndexOf('/') + 1), colId: rest.slice(split + 1) };
}

/** What is sent: the cursor's cell first, then the other selected cells, each once. */
export function cellIdsToSend(cursor: CellAt | null, selected: CellAt[]): string[] {
  const cells = cursor ? [cursor, ...selected] : selected;
  const ids = cells.map(({ rowId, colId }) => `${CELL_PREFIX}${rowId}:${colId}`);
  return [...new Set(ids)].slice(0, MAX_CELLS_SENT);
}

/** Cells as someone sent them; anything else (a board's element ids, unsafe ids) left out. */
export function cellsReceived(ids: readonly string[]): CellAt[] {
  return ids.flatMap((id) => {
    if (!id.startsWith(CELL_PREFIX)) return [];
    const [rowId, colId, ...extra] = id.slice(CELL_PREFIX.length).split(':');
    return extra.length === 0 && SAFE_ID.test(rowId ?? '') && SAFE_ID.test(colId ?? '') ? [{ rowId, colId }] : [];
  });
}

/** A name as a CSS string: quoted, no line breaks or angle brackets, short. */
const cssString = (text: string) => JSON.stringify(text.replace(/[\u0000-\u001f<>\\]/g, '').slice(0, 40));
const safeColor = (color: string) => (SAFE_COLOR.test(color) ? color : FALLBACK_COLOR);

/** The cell wherever its node shows (a node can show under several parents). */
const cellSelector = ({ rowId, colId }: CellAt, row = 'tr') =>
  `.tree-table tbody ${row}:is([data-path-key=${JSON.stringify(rowId)}],[data-path-key$=${JSON.stringify(`/${rowId}`)}]) > td[data-col=${JSON.stringify(colId)}]`;

/** The stylesheet showing others' cursors: a frame in their colour, their name in its corner, their selection tinted. */
export function othersCursorsCss(others: readonly TableCursor[]): string {
  return others.flatMap(({ name, color: sent, cursor, cells }) => {
    const color = safeColor(sent);
    const tint = `color-mix(in srgb, ${color} 14%, transparent)`;
    const selection = cells.filter((cell) => cell.rowId !== cursor.rowId || cell.colId !== cursor.colId);
    return [
      ...(selection.length > 0 ? [`${selection.map((cell) => cellSelector(cell)).join(',')}{background-image:linear-gradient(${tint},${tint})}`] : []),
      `${cellSelector(cursor)}{box-shadow:inset 0 0 0 2px ${color}}`,
      // Not while a row is dragged over it: that row's cells show where it would drop (also an ::after).
      `${cellSelector(cursor, 'tr:not(.row-drop-before,.row-drop-after)')}::after{content:${cssString(name)};position:absolute;top:0;right:0;z-index:3;`
        + `padding:0 4px;border-radius:0 0 0 3px;font-size:10px;line-height:14px;color:#fff;background:${color};pointer-events:none;white-space:nowrap}`,
    ];
  }).join('\n');
}
