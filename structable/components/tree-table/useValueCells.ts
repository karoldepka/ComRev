import { useRef } from 'react';
import { toast } from 'sonner';
import type { DataRow } from '../../types/table';
import { ADD_COL_VIRTUAL_ID, FULL_NAME_COL_ID, ROW_NUM_COL_ID, isTimestampColumn, type Column, type TreeRow } from './columns';
import { cellCopyText, copiedCellValue, parseCellText } from './cellText';
import { numberSeries, seriesValue, type FillTarget } from './fill';
import { NOW_LABELS, nowText, type NowKind } from './insertNow';
import { rowTitle } from './search';
import { copyCells, type CopiedCells } from '../../services/cellClipboard';
import { settings$, type Settings } from '../../services/settings';
import { parseTsv } from '../../services/tsv';
import { urlPreview } from '../../services/urlPreview';
import type { UndoHistory } from '../../services/undoHistory';
import { singleUrl, urlLink, urlShortName } from '../../utils/embeddedCells';
import { rowVal } from '../../utils/rowVal';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

type CursorPos = { row: number; col: number };

/** Selected cells as a block: displayed rows × columns, in display order. */
export type CellBlock = { rowIndexes: number[]; columns: Column[] };

type Options = {
  tableId: string;
  treeRows: TreeRow[];
  /** The table's rows now (names of nodes, a cell's value when a preview arrives). */
  rowsRef: { readonly current: DataRow[] };
  /** Rows of the tables reference attributes link to, by table: a linked node is named from there too. */
  linkedRowsByTable?: Map<string, DataRow[]>;
  selectableColumns: Column[];
  selectedKeys: string[];
  cursorPos: CursorPos | null;
  cellKey: (rowIndex: number, colId: string) => string;
  rowIndexOfKey: (key: string) => number;
  selectBlock: (from: CursorPos, to: CursorPos) => void;
  isCellEditable: (colId: string, rowId?: string) => boolean;
  /** False: not saved (a required value is not left empty). */
  persistCellValue: (rowId: string, colId: string, value: unknown) => boolean;
  undoHistory: UndoHistory;
  /** A cell is being edited (the fill handle hides meanwhile). */
  isEditing: boolean;
  valueCells: Settings['valueCells'];
};

/**
 * Value cells like a spreadsheet's (Settings: "Cells outside the name column"): the selection as a block of cells,
 * whose values are copied, cut, cleared, pasted, filled down or right (also by dragging the fill handle, a series of
 * numbers continuing), or given today's date.
 */
export function useValueCells({
  tableId, treeRows, rowsRef, linkedRowsByTable, selectableColumns, selectedKeys, cursorPos, cellKey, rowIndexOfKey, selectBlock,
  isCellEditable, persistCellValue, undoHistory, isEditing, valueCells,
}: Options) {
  /** The selected cells (else the cursor's) as a block: displayed rows × columns, in display order. */
  const selectedCellBlock = (): CellBlock | null => {
    const cursorKey = cursorPos ? cellKey(cursorPos.row, selectableColumns[cursorPos.col]?.id ?? '') : null;
    const keys = selectedKeys.filter((key) => key.startsWith('cell:'));
    const cells = (keys.length > 0 ? keys : cursorKey ? [cursorKey] : [])
      .map((key) => ({ rowIndex: rowIndexOfKey(key), columnIndex: selectableColumns.findIndex((col) => col.id === key.split(':').slice(2).join(':')) }))
      .filter(({ rowIndex, columnIndex }) => rowIndex >= 0 && rowIndex < treeRows.length && columnIndex >= 0);
    if (cells.length === 0) return null;
    const rowIndexes = [...new Set(cells.map((cell) => cell.rowIndex))].sort((a, b) => a - b);
    const columnIndexes = [...new Set(cells.map((cell) => cell.columnIndex))].sort((a, b) => a - b);
    const columns = columnIndexes.map((index) => selectableColumns[index]).filter((col) => col.id !== ROW_NUM_COL_ID && col.id !== ADD_COL_VIRTUAL_ID);
    return columns.length > 0 ? { rowIndexes, columns } : null;
  };

  /** Copy / paste / clear act on the values here (a block reaching beyond the name column), not on the nodes. */
  const actsOnValues = (block: { columns: Column[] }) =>
    settings$.value.valueCells === 'sheet' && block.columns.some((col) => col.id !== FULL_NAME_COL_ID);

  const nameOfNode = (id: string) => {
    const own = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === id);
    if (own) return rowTitle(own);
    for (const linked of linkedRowsByTable?.values() ?? []) {
      const row = linked.find((candidate) => String(candidate['id'] ?? '') === id);
      if (row) return rowTitle(row);
    }
    return undefined;
  };

  /** Each cell of the block that can be written: its node, column and value now. */
  const writableCells = (block: { rowIndexes: number[]; columns: Column[] }) => block.rowIndexes.flatMap((rowIndex) => {
    const treeRow = treeRows[rowIndex];
    return block.columns
      .filter((col) => isCellEditable(col.id, treeRow.rowId) && parseCellText(col, '').ok)
      .map((col) => ({ rowId: treeRow.rowId, col, value: rowVal(treeRow.row, col.id, col.sourcePath) }));
  });

  const cellsLabel = (count: number) => (count === 1 ? '1 cell' : `${count} cells`);

  /**
   * The block's values on the clipboard (for this app as they are, for others as text); cut also clears them, but
   * only once they are there: a refused clipboard must not cost the values.
   */
  const copyValues = (block: { rowIndexes: number[]; columns: Column[] }, cut: boolean) => {
    const values = block.rowIndexes.map((rowIndex) =>
      block.columns.map((col) => rowVal(treeRows[rowIndex].row, col.id, col.sourcePath) ?? null));
    const texts = values.map((row) => row.map((value, index) => cellCopyText(value, nameOfNode, block.columns[index])));
    const count = block.rowIndexes.length * block.columns.length;
    copyCells({ tableId, columnIds: block.columns.map((col) => col.id), values }, texts)
      .then(() => {
        if (cut) clearValues(block);
        toast.success(`${cut ? 'Cut' : 'Copied'} ${cellsLabel(count)}.`, { id: 'app-clipboard', duration: 1500 });
      })
      .catch((error: unknown) => {
        logger.warn({ error: String(error) }, 'clipboard: could not copy the cell values');
        showProblem(`Could not ${cut ? 'cut (nothing was cleared)' : 'copy the values'}`, error);
      });
  };

  /** Empty the block's cells (those that can be written). */
  const clearValues = (block: { rowIndexes: number[]; columns: Column[] }) => {
    const cells = writableCells(block).filter(({ value }) => value !== null && value !== undefined && value !== '');
    if (cells.length === 0) return;
    undoHistory.group(`Clear ${cellsLabel(cells.length)}`, () => {
      for (const { rowId, col } of cells) persistCellValue(rowId, col.id, col.id === FULL_NAME_COL_ID ? '' : null);
    });
  };

  /** One cell's value into another cell; `value` (e.g. the next number of a series) instead of the source's. */
  type CellCopy = { from: { rowIndex: number; col: Column }; to: { rowIndex: number; col: Column }; value?: number };

  /**
   * Each copy's value into its target cell, as one undo step (`copiedCellValue`: as it is where it fits). A cell
   * that cannot take it is left as it is, and said so.
   */
  const fillCells = (label: string, copies: CellCopy[]) => {
    const refused = new Set<string>();
    let written = 0;
    undoHistory.group(`${label} ${cellsLabel(copies.length)}`, () => {
      for (const { from, to, value } of copies) {
        const target = treeRows[to.rowIndex];
        if (!target || !isCellEditable(to.col.id, target.rowId) || !parseCellText(to.col, '').ok) continue;
        const sourceValue = value ?? rowVal(treeRows[from.rowIndex].row, from.col.id, from.col.sourcePath);
        const parsed = copiedCellValue(to.col, {
          value: sourceValue, sameColumn: from.col.id === to.col.id, text: cellCopyText(sourceValue, nameOfNode, from.col),
        });
        if (!parsed.ok) { refused.add(parsed.reason); continue; }
        if (!persistCellValue(target.rowId, to.col.id, parsed.value ?? (to.col.id === FULL_NAME_COL_ID ? '' : null))) { refused.add(`${to.col.label} is required`); continue; }
        written += 1;
      }
    });
    if (refused.size > 0) toast.warning(`Filled ${cellsLabel(written)}; left out: ${[...refused].slice(0, 3).join('; ')}.`, { id: 'fill-cells' });
    else if (written === 0 && copies.length > 0) toast.info('Nothing filled: those cells cannot be edited.', { id: 'fill-cells' });
  };

  /** Today's date / the time into every editable cell of the block, as one undo step. */
  const insertNow = (block: CellBlock, kind: NowKind) => {
    const refused = new Set<string>();
    let written = 0;
    undoHistory.group(`Insert ${NOW_LABELS[kind]}`, () => {
      for (const rowIndex of block.rowIndexes) {
        const target = treeRows[rowIndex];
        for (const col of block.columns) {
          if (!target || !isCellEditable(col.id, target.rowId)) continue;
          const parsed = parseCellText(col, nowText(kind, isTimestampColumn(col)));
          if (!parsed.ok) { refused.add(parsed.reason); continue; }
          persistCellValue(target.rowId, col.id, parsed.value);
          written += 1;
        }
      }
    });
    if (refused.size > 0) toast.warning(`Inserted ${NOW_LABELS[kind]} into ${cellsLabel(written)}; left out: ${[...refused].slice(0, 3).join('; ')}.`, { id: 'insert-now' });
    else if (written === 0) toast.info('Nothing inserted: those cells cannot be edited.', { id: 'insert-now' });
  };

  /** Each column's top value into the cells below it in the block. */
  const fillDown = (block: CellBlock) => {
    if (block.rowIndexes.length < 2) {
      toast.info('Select the cells to fill: the top one is copied into those below it.', { id: 'fill-down' });
      return;
    }
    const [top, ...below] = block.rowIndexes;
    fillCells('Fill down', below.flatMap((rowIndex) => block.columns.map((col) => ({ from: { rowIndex: top, col }, to: { rowIndex, col } }))));
  };

  /** Each row's leftmost value into the cells right of it in the block. */
  const fillRight = (block: CellBlock) => {
    if (block.columns.length < 2) {
      toast.info('Select the cells to fill: the leftmost one is copied into those right of it.', { id: 'fill-right' });
      return;
    }
    const [left, ...right] = block.columns;
    fillCells('Fill right', block.rowIndexes.flatMap((rowIndex) => right.map((col) => ({ from: { rowIndex, col: left }, to: { rowIndex, col } }))));
  };

  /**
   * The fill handle's drop: the block repeated down to `to.rowIndex` (a column of numbers in steps continues the
   * series, as in Google Sheets: 1, 2 → 3, 4, …) or right to `to.columnIndex`.
   */
  const fillOut = (source: CellBlock, to: FillTarget) => {
    const { rowIndexes, columns } = source;
    if ('rowIndex' in to) {
      const bottom = rowIndexes[rowIndexes.length - 1];
      const steps = new Map(columns.map((col) => [col.id, numberSeries(rowIndexes.map((rowIndex) => rowVal(treeRows[rowIndex].row, col.id, col.sourcePath)))]));
      const copies: CellCopy[] = [];
      for (let rowIndex = bottom + 1; rowIndex <= to.rowIndex; rowIndex++) {
        const offset = rowIndex - bottom - 1;
        for (const col of columns) {
          const series = steps.get(col.id);
          copies.push({ from: { rowIndex: rowIndexes[offset % rowIndexes.length], col }, to: { rowIndex, col }, value: series ? seriesValue(series, offset + 1) : undefined });
        }
      }
      fillCells('Fill down', copies);
      return;
    }
    const rightmost = selectableColumns.findIndex((col) => col.id === columns[columns.length - 1].id);
    const targets = selectableColumns.slice(rightmost + 1, to.columnIndex + 1).filter((col) => col.id !== ROW_NUM_COL_ID && col.id !== ADD_COL_VIRTUAL_ID);
    fillCells('Fill right', rowIndexes.flatMap((rowIndex) => targets.map((col, offset) => ({ from: { rowIndex, col: columns[offset % columns.length] }, to: { rowIndex, col } }))));
  };

  // ── Fill handle (Google Sheets): drag the selection's corner down or right to copy it there ──
  const fillDragRef = useRef<{ source: CellBlock; to: FillTarget | null } | null>(null);
  /** Corners of a block, as positions in selectableColumns. */
  const blockCorners = (block: CellBlock) => ({
    top: block.rowIndexes[0],
    bottom: block.rowIndexes[block.rowIndexes.length - 1],
    left: selectableColumns.findIndex((col) => col.id === block.columns[0].id),
    right: selectableColumns.findIndex((col) => col.id === block.columns[block.columns.length - 1].id),
  });
  const fillHandleStart = () => {
    const block = selectedCellBlock();
    fillDragRef.current = block ? { source: block, to: null } : null;
  };
  /** Dragged over a cell: below the block fills down, right of it fills right (shown as the selection). */
  const fillHandleOver = (key: string) => {
    const drag = fillDragRef.current;
    if (!drag) return;
    const { top, bottom, left, right } = blockCorners(drag.source);
    const rowIndex = rowIndexOfKey(key);
    const columnIndex = selectableColumns.findIndex((col) => col.id === key.split(':').slice(2).join(':'));
    drag.to = rowIndex > bottom ? { rowIndex } : columnIndex > right ? { columnIndex } : null;
    const end = drag.to && 'rowIndex' in drag.to ? { row: drag.to.rowIndex, col: right } : { row: bottom, col: drag.to?.columnIndex ?? right };
    selectBlock({ row: top, col: left }, end);
  };
  /** The selection's bottom-right cell, where the fill handle sits (value cells only, not while editing). */
  const fillCornerKey = (() => {
    if (isEditing || valueCells !== 'sheet') return null;
    const block = selectedCellBlock();
    if (!block || !actsOnValues(block)) return null;
    return cellKey(block.rowIndexes[block.rowIndexes.length - 1], block.columns[block.columns.length - 1].id);
  })();
  const fillHandleEnd = (cancelled: boolean) => {
    const drag = fillDragRef.current;
    fillDragRef.current = null;
    if (!drag) return;
    if (!cancelled && drag.to) {
      fillOut(drag.source, drag.to);
      return;
    }
    const { top, bottom, left, right } = blockCorners(drag.source);
    selectBlock({ row: top, col: left }, { row: bottom, col: right });
  };

  /**
   * A web address pasted into a text cell: the page's preview (UrlPreviewCell), at once named after the address,
   * then after the page's title when it arrives (unless the cell changed meanwhile).
   */
  const pasteUrlPreview = (rowId: string, colId: string, url: string) => {
    const first = urlLink(urlShortName(url), url);
    persistCellValue(rowId, colId, first);
    void urlPreview(url).then((preview) => {
      if (!preview?.title) return;
      const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
      if (row && rowVal(row, colId) === first) persistCellValue(rowId, colId, urlLink(preview.title, url));
    });
  };

  /**
   * Paste cells as a spreadsheet does: one value fills every selected cell; a block goes right and down from the
   * selection's top-left cell. Cells copied in this app (`copied`) keep their formatting, pictures and links; from
   * elsewhere, tab-separated text. Cells that cannot take a value are left as they are, and said so.
   */
  const pasteValues = (text: string, block: { rowIndexes: number[]; columns: Column[] }, copied: CopiedCells | null) => {
    const texts = parseTsv(text);
    type PastedCell = { text: string; copied?: { value: unknown; columnId: string } };
    const pasted: PastedCell[][] = copied
      ? copied.values.map((row, rowIndex) => row.map((value, columnIndex) => (
        { text: texts[rowIndex]?.[columnIndex] ?? '', copied: { value, columnId: copied.columnIds[columnIndex] } })))
      : texts.map((row) => row.map((cellText) => ({ text: cellText })));
    if (pasted.length === 0) {
      toast.info('Nothing to paste.');
      return;
    }
    const startColumn = selectableColumns.indexOf(block.columns[0]);
    const fillSelection = pasted.length === 1 && pasted[0].length === 1 && block.rowIndexes.length * block.columns.length > 1;
    const targets = fillSelection
      ? block.rowIndexes.flatMap((rowIndex) => block.columns.map((col) => ({ rowIndex, col, cell: pasted[0][0] })))
      : pasted.flatMap((cells, rowOffset) => cells.map((cell, columnOffset) => ({
        rowIndex: block.rowIndexes[0] + rowOffset, col: selectableColumns[startColumn + columnOffset], cell,
      })));
    const isOutside = (rowIndex: number, col: Column | undefined) => !col || col.id === ADD_COL_VIRTUAL_ID || rowIndex >= treeRows.length;
    const outside = targets.filter(({ rowIndex, col }) => isOutside(rowIndex, col)).length;
    const refused: string[] = [];
    let written = 0;
    undoHistory.group(`Paste ${cellsLabel(targets.length - outside)}`, () => {
      for (const { rowIndex, col, cell } of targets) {
        if (isOutside(rowIndex, col) || col.id === ROW_NUM_COL_ID) continue;
        const rowId = treeRows[rowIndex].rowId;
        if (!isCellEditable(col.id, rowId)) {
          refused.push(`${col.label} cannot be edited`);
          continue;
        }
        const parsed = cell.copied
          ? copiedCellValue(col, { value: cell.copied.value, sameColumn: copied?.tableId === tableId && cell.copied.columnId === col.id, text: cell.text })
          : parseCellText(col, cell.text);
        if (!parsed.ok) {
          refused.push(parsed.reason);
          continue;
        }
        const mayPreview = !cell.copied && targets.length === 1 && typeof parsed.value === 'string' && settings$.value.urlPreviewOnPaste;
        const url = mayPreview ? singleUrl(cell.text) : null;
        if (url) pasteUrlPreview(rowId, col.id, url);
        else if (!persistCellValue(rowId, col.id, parsed.value ?? (col.id === FULL_NAME_COL_ID ? '' : null))) {
          refused.push(`${col.label} is required`);
          continue;
        }
        written += 1;
      }
    });
    logger.info({ written, refused: refused.length, outside }, 'pasted values');
    if (refused.length > 0 || outside > 0) {
      const notes = [
        refused.length > 0 ? `${cellsLabel(refused.length)} left as they were (${refused[0]})` : '',
        outside > 0 ? `${cellsLabel(outside)} fell outside the table` : '',
      ].filter(Boolean).join('; ');
      toast.info(`Pasted ${cellsLabel(written)}; ${notes}.`, { duration: 6000 });
    }
  };


  return {
    selectedCellBlock,
    actsOnValues,
    nameOfNode,
    copyValues,
    clearValues,
    insertNow,
    fillDown,
    fillRight,
    fillHandleStart,
    fillHandleOver,
    fillCornerKey,
    fillHandleEnd,
    pasteValues,
  };
}
