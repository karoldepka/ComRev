import { toast } from 'sonner';
import { rowVal } from '../../utils/rowVal';
import { cellCopyText, parseCellText } from './cellText';
import { FULL_NAME_COL_ID, type Column, type TreeRow } from './columns';
import { countMatches, findPattern, replaceMatches, type FindOptions } from './findReplace';

/** Where Find and replace looks: every shown cell of this view, or only the selected ones. */
export type FindScope = 'view' | 'selection';

export type FindRequest = { query: string; replacement: string; options: FindOptions; scope: FindScope };

/** What the dialog shows under the search: matches and cells, or why the search is not valid. */
export type FindSummary = { matches: number; cells: number } | { error: string } | null;

type CellBlock = { rowIndexes: number[]; columns: Column[] };

type Deps = {
  treeRows: TreeRow[];
  /** Columns the cursor moves through, in display order. */
  columns: Column[];
  cursor: { row: number; col: number } | null;
  selectedBlock: () => CellBlock | null;
  isCellEditable: (colId: string, rowId: string) => boolean;
  /** False: not saved (a required value is not left empty). */
  persistCellValue: (rowId: string, colId: string, value: unknown) => boolean;
  groupUndo: (label: string, apply: () => void) => void;
  nameOfNode: (id: string) => string | undefined;
  selectCell: (rowIndex: number, columnId: string) => void;
};

type Cell = { rowIndex: number; col: Column; text: string; value: unknown };

/** Find and replace over the table's cells (Google Sheets / Docs: Ctrl+H); every replacement is one undo step. */
export function useFindReplace({ treeRows, columns, cursor, selectedBlock, isCellEditable, persistCellValue, groupUndo, nameOfNode, selectCell }: Deps) {
  /** Cells that hold text one can replace in (not links, files or matrices; not read-only), row by row. */
  const cellsIn = (scope: FindScope): Cell[] => {
    const block = scope === 'selection' ? selectedBlock() : null;
    const rowIndexes = block ? block.rowIndexes : treeRows.map((_, index) => index);
    const scopeColumns = (block ? block.columns : columns).filter((col) => !col.matrix && parseCellText(col, '').ok);
    return rowIndexes.flatMap((rowIndex) => {
      const treeRow = treeRows[rowIndex];
      if (!treeRow) return [];
      return scopeColumns
        .filter((col) => isCellEditable(col.id, treeRow.rowId))
        .map((col) => {
          const value = rowVal(treeRow.row, col.id, col.sourcePath);
          return { rowIndex, col, value, text: typeof value === 'string' ? value : cellCopyText(value, nameOfNode, col) };
        });
    });
  };

  const patternOf = (request: FindRequest) => findPattern(request.query, request.options);

  const summarize = (request: FindRequest): FindSummary => {
    const found = patternOf(request);
    if (!found) return null;
    if ('error' in found) return found;
    let matches = 0;
    let cells = 0;
    for (const cell of cellsIn(request.scope)) {
      const count = countMatches(cell.text, found.pattern, request.options);
      matches += count;
      if (count > 0) cells += 1;
    }
    return { matches, cells };
  };

  /** The next matching cell after the cursor (row by row, then from the top again), selected. */
  const findNext = (request: FindRequest): boolean => {
    const found = patternOf(request);
    if (!found || 'error' in found) return false;
    const matching = cellsIn(request.scope).filter((cell) => countMatches(cell.text, found.pattern, request.options) > 0);
    if (matching.length === 0) {
      toast.info(`"${request.query}" is not in ${request.scope === 'selection' ? 'the selected cells' : 'this view'}.`, { id: 'find-replace' });
      return false;
    }
    const cursorColumnId = cursor ? columns[cursor.col]?.id : undefined;
    const cursorColumn = columns.findIndex((col) => col.id === cursorColumnId);
    const after = (cell: Cell) => cursor !== null
      && (cell.rowIndex > cursor.row || (cell.rowIndex === cursor.row && columns.indexOf(cell.col) > cursorColumn));
    const next = matching.find(after) ?? matching[0];
    selectCell(next.rowIndex, next.col.id);
    return true;
  };

  /** The new value of a cell after replacing, or why it cannot take it (e.g. a number cell given text). */
  const replacedValue = (cell: Cell, pattern: RegExp, request: FindRequest): { ok: true; value: unknown } | { ok: false; reason: string } | null => {
    const text = replaceMatches(cell.text, pattern, request.replacement, request.options);
    if (text === cell.text) return null;
    if (typeof cell.value === 'string' || cell.value == null) return { ok: true, value: text };
    return parseCellText(cell.col, text);
  };

  const write = (cell: Cell, value: unknown) =>
    persistCellValue(treeRows[cell.rowIndex].rowId, cell.col.id, value ?? (cell.col.id === FULL_NAME_COL_ID ? '' : null));

  /** Every match replaced, as one undo step; cells that cannot take the new text are left as they are, and said so. */
  const replaceAll = (request: FindRequest): number => {
    const found = patternOf(request);
    if (!found || 'error' in found) return 0;
    const refused = new Set<string>();
    let replaced = 0;
    const changes = cellsIn(request.scope).flatMap((cell) => {
      const next = replacedValue(cell, found.pattern, request);
      if (!next) return [];
      if (!next.ok) { refused.add(next.reason); return []; }
      return [{ cell, value: next.value }];
    });
    if (changes.length > 0) {
      groupUndo(`Replace "${request.query}" in ${changes.length === 1 ? '1 cell' : `${changes.length} cells`}`, () => {
        for (const { cell, value } of changes) {
          if (write(cell, value)) replaced += 1;
          else refused.add(`${cell.col.label} is required`);
        }
      });
    }
    const leftOut = refused.size > 0 ? `; left out: ${[...refused].slice(0, 3).join('; ')}` : '';
    toast[refused.size > 0 ? 'warning' : 'success'](`Replaced in ${replaced === 1 ? '1 cell' : `${replaced} cells`}${leftOut}.`, { id: 'find-replace' });
    return replaced;
  };

  /** The cursor's cell replaced (if it matches), then on to the next match. */
  const replaceCurrent = (request: FindRequest): void => {
    const found = patternOf(request);
    if (!found || 'error' in found) return;
    const cursorColumnId = cursor ? columns[cursor.col]?.id : undefined;
    const current = cellsIn(request.scope).find((cell) => cell.rowIndex === cursor?.row && cell.col.id === cursorColumnId);
    const next = current ? replacedValue(current, found.pattern, request) : null;
    if (current && next?.ok) groupUndo(`Replace "${request.query}"`, () => write(current, next.value));
    else if (next && !next.ok) toast.warning(`Not replaced: ${next.reason}.`, { id: 'find-replace' });
    findNext(request);
  };

  return { summarize, findNext, replaceCurrent, replaceAll };
}
