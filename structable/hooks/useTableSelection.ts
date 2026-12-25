import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

type Column = { id: string; subColumns?: Column[] };
type CursorPos = { row: number; col: number };
type ArrowDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

/**
 * Selection is kept by identity, never by on-screen position: a body cell's key is `cell:<rowId>:<columnId>`
 * where rowId is the displayed row's stable id (its tree path — a node shown under two parents is two rows).
 * So adding, deleting, moving, filtering or completing rows never shifts the selection onto other rows.
 * Positions ({row, col}) are derived from the current rows, for arrow-key arithmetic only.
 */
export type Layout = {
  cols: Column[];
  headerKeys: Map<string, string>;
  rowIds: string[];
  rowIndexById: Map<string, number>;
  /** Whether the line to add a row follows the rows (not where none may be added). */
  hasAddRow: boolean;
};

/** A whole column (its header and every cell) or a whole row (every cell, the first `lastCol + 1` columns). */
/** A whole column (header click), row ('#' cell click), or everything (the '#' header, as Sheets' corner). */
export type Line = 'column' | 'row' | 'all';

/** The row id inside a `cell:` key. */
export const cellKeyRowId = (key: string): string | null => (key.startsWith('cell:') ? key.split(':')[1] ?? null : null);

export function keyToCursor(key: string, layout: Layout): CursorPos | null {
  const parts = key.split(':');
  const col = layout.cols.findIndex((c) => c.id === (key.startsWith('cell:') ? parts.slice(2).join(':') : parts[1]));
  if (col < 0) return null;
  if (key.startsWith('header:')) return { row: -1, col };
  if (key.startsWith('add-row:')) return { row: layout.rowIds.length, col };
  if (key.startsWith('cell:')) {
    const row = layout.rowIndexById.get(parts[1]);
    return row === undefined ? null : { row, col };
  }
  return null;
}

function cursorToKey(pos: CursorPos, layout: Layout): string | null {
  if (pos.col < 0 || pos.col >= layout.cols.length) return null;
  const col = layout.cols[pos.col];
  if (pos.row === -1) return layout.headerKeys.get(col.id) ?? null;
  if (pos.row === layout.rowIds.length) return layout.hasAddRow ? `add-row:${col.id}` : null;
  if (pos.row < 0 || pos.row > layout.rowIds.length) return null;
  return `cell:${layout.rowIds[pos.row]}:${col.id}`;
}

function keysInRange(anchor: CursorPos, pos: CursorPos, layout: Layout): string[] {
  const keys: string[] = [];
  for (let r = Math.min(anchor.row, pos.row); r <= Math.max(anchor.row, pos.row); r++) {
    for (let c = Math.min(anchor.col, pos.col); c <= Math.max(anchor.col, pos.col); c++) {
      const key = cursorToKey({ row: r, col: c }, layout);
      if (key) keys.push(key);
    }
  }
  return keys;
}

/** The keys of the whole columns (or rows) from `anchor`'s to `pos`'s, as a header (or '#' cell) click selects them. */
export function lineKeys(line: Line, anchor: CursorPos, pos: CursorPos, layout: Layout, lastCol: number): string[] {
  if (line === 'all') return keysInRange({ row: -1, col: 0 }, { row: layout.rowIds.length - 1, col: lastCol }, layout);
  return line === 'column'
    ? keysInRange({ row: -1, col: anchor.col }, { row: layout.rowIds.length - 1, col: pos.col }, layout)
    : keysInRange({ row: anchor.row, col: 0 }, { row: pos.row, col: lastCol }, layout);
}

function movePosition(pos: CursorPos, direction: ArrowDirection, leafColumnCount: number, numRows: number): CursorPos {
  let { row, col } = pos;
  if (direction === 'ArrowUp') {
    if (row === numRows) row = numRows > 0 ? numRows - 1 : -1;
    else if (row > 0) row--;
    else if (row === 0) row = -1;
  }
  if (direction === 'ArrowDown') {
    if (row === -1) row = 0;
    else if (row < numRows) row++;
  }
  if (direction === 'ArrowLeft' && col > 0) col--;
  if (direction === 'ArrowRight' && col < leafColumnCount - 1) col++;
  return { row, col };
}

/** `rowIds`: the displayed rows' stable ids, in display order. */
export function useTableSelection(
  visibleLeafColumns: Column[],
  leafHeaderKey: Map<string, string>,
  rowIds: string[],
  hasAddRow: boolean,
) {
  const layout = useMemo<Layout>(() => ({
    cols: visibleLeafColumns,
    headerKeys: leafHeaderKey,
    rowIds,
    rowIndexById: new Map(rowIds.map((id, index) => [id, index])),
    hasAddRow,
  }), [visibleLeafColumns, leafHeaderKey, rowIds, hasAddRow]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const [storedKeys, setSelectedKeys] = useState<string[]>([]);
  const [cursorKey, setCursorKey] = useState<string | null>(null);
  const anchorKeyRef = useRef<string | null>(null);
  // Mouse drag-select: `base` is kept (Ctrl/Cmd-drag adds the range to the existing selection).
  const dragRef = useRef<{ anchorKey: string; base: string[]; lastKey: string } | null>(null);

  // Keys of rows that are no longer displayed drop out (they come back if the row does, e.g. undo/filter).
  const selectedKeys = useMemo(
    () => storedKeys.filter((key) => !key.startsWith('cell:') || layout.rowIndexById.has(key.split(':')[1])),
    [storedKeys, layout],
  );
  const cursorPos = useMemo(() => (cursorKey ? keyToCursor(cursorKey, layout) : null), [cursorKey, layout]);

  // The cursor's row disappeared (deleted, filtered out): the cursor stays at the same place on screen.
  const lastCursorPosRef = useRef<CursorPos | null>(null);
  useLayoutEffect(() => {
    if (cursorPos) {
      lastCursorPosRef.current = cursorPos;
      return;
    }
    const last = lastCursorPosRef.current;
    if (!cursorKey || !last || last.row < 0) return;
    const row = Math.min(last.row, layout.rowIds.length - 1);
    const key = row >= 0 ? cursorToKey({ row, col: last.col }, layout) : null;
    setCursorKey(key);
    if (key && selectedKeys.length === 0) setSelectedKeys([key]);
  }, [cursorPos, cursorKey, layout, selectedKeys.length]);

  const setCursorPos = useCallback((pos: CursorPos | null) => {
    setCursorKey(pos ? cursorToKey(pos, layoutRef.current) : null);
  }, []);

  const positionOf = (key: string | null) => (key ? keyToCursor(key, layoutRef.current) : null);

  const beginDrag = useCallback((key: string, additive: boolean) => {
    if (!keyToCursor(key, layoutRef.current)) return;
    dragRef.current = { anchorKey: key, base: additive ? storedKeys : [], lastKey: key };
  }, [storedKeys]);

  /** Returns true once the drag has left its starting cell (i.e. it is a range drag, not a click). */
  const extendDrag = useCallback((key: string): boolean => {
    const drag = dragRef.current;
    if (!drag || key === drag.lastKey) return !!drag && drag.lastKey !== drag.anchorKey;
    const anchor = keyToCursor(drag.anchorKey, layoutRef.current);
    const pos = keyToCursor(key, layoutRef.current);
    if (!anchor || !pos) return drag.lastKey !== drag.anchorKey;
    drag.lastKey = key;
    setSelectedKeys([...new Set([...drag.base, ...keysInRange(anchor, pos, layoutRef.current)])]);
    anchorKeyRef.current = drag.anchorKey;
    setCursorKey(key);
    return true;
  }, []);

  /** Returns true if the finished drag was a range drag (the following click should be ignored). */
  const endDrag = useCallback((): boolean => {
    const drag = dragRef.current;
    dragRef.current = null;
    return !!drag && drag.lastKey !== drag.anchorKey;
  }, []);

  const selectKey = useCallback((key: string, multi: boolean, shift?: boolean) => {
    const anchor = positionOf(anchorKeyRef.current);
    const pos = positionOf(key);
    if (shift && anchor && pos) {
      setSelectedKeys(keysInRange(anchor, pos, layoutRef.current));
      setCursorKey(key);
      return;
    }
    setSelectedKeys((prev) => {
      const has = prev.includes(key);
      if (multi) return has ? prev.filter((k) => k !== key) : [...prev, key];
      return [key]; // single-click always selects; deselecting by re-clicking is non-standard in spreadsheets
    });
    if (!multi) anchorKeyRef.current = key;
    setCursorKey(key);
  }, []);

  const moveCursor = useCallback((direction: ArrowDirection, extend = false) => {
    const current = layoutRef.current;
    const pos = positionOf(cursorKey) ?? (current.rowIds.length > 0 && current.cols.length > 0 ? { row: 0, col: 0 } : null);
    if (!pos) return;
    const newPos = movePosition(pos, direction, current.cols.length, current.rowIds.length);
    const key = cursorToKey(newPos, current);
    if (!key) return;
    if (extend) {
      const anchor = positionOf(anchorKeyRef.current) ?? pos;
      if (!anchorKeyRef.current) anchorKeyRef.current = cursorToKey(pos, current);
      setSelectedKeys(keysInRange(anchor, newPos, current));
    } else {
      setSelectedKeys([key]);
      anchorKeyRef.current = key;
    }
    setCursorKey(key);
  }, [cursorKey]);

  /**
   * A header (or '#' cell) clicked: its whole column (or row) selected, the cursor on what was clicked. `shift`: every
   * column (row) from the anchor's; `multi`: added to what is selected. `lastCol`: the last column a row spans.
   */
  const selectLine = useCallback((key: string, line: Line, lastCol: number, multi: boolean, shift?: boolean) => {
    const current = layoutRef.current;
    const pos = keyToCursor(key, current);
    if (!pos) return;
    const anchor = (shift && anchorKeyRef.current && keyToCursor(anchorKeyRef.current, current)) || pos;
    const keys = lineKeys(line, anchor, pos, current, lastCol);
    setSelectedKeys((prev) => (multi ? [...new Set([...prev, ...keys])] : keys));
    if (!shift) anchorKeyRef.current = key;
    setCursorKey(key);
  }, []);

  /** Selects the block between two positions (a whole row / column); the cursor stays where it is. */
  const selectBlock = useCallback((from: CursorPos, to: CursorPos) => {
    setSelectedKeys(keysInRange(from, to, layoutRef.current));
  }, []);

  /** Leaves only the cursor's cell selected. */
  const collapseToCursor = useCallback(() => {
    if (!cursorKey) return;
    setSelectedKeys([cursorKey]);
    anchorKeyRef.current = cursorKey;
  }, [cursorKey]);

  const selectedSet = new Set(selectedKeys); // stable reference only needed in render
  /** Ids of rows with a selected cell. */
  const selectedRows = new Set(selectedKeys.map(cellKeyRowId).filter((id): id is string => id !== null));
  const selectedCols = new Set([
    ...selectedKeys.filter((k) => k.startsWith('cell:')).map((k) => k.split(':').slice(2).join(':')),
    ...selectedKeys.filter((k) => k.startsWith('header:')).map((k) => k.split(':')[1]),
    ...selectedKeys.filter((k) => k.startsWith('add-row:')).map((k) => k.split(':')[1]),
  ]);
  const addRowIsSelected = selectedKeys.some((k) => k.startsWith('add-row:'));

  return {
    selectedKeys, setSelectedKeys,
    cursorPos, setCursorPos,
    selectedSet, selectedRows, selectedCols,
    addRowIsSelected,
    selectKey,
    moveCursor,
    selectBlock, selectLine, collapseToCursor,
    beginDrag, extendDrag, endDrag,
    cursorToKey: (pos: CursorPos) => cursorToKey(pos, layoutRef.current),
  };
}
