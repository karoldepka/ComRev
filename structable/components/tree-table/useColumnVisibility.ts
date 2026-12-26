import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import type { Column } from './columns';
import type { Access } from '../../services/access';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';

/** How long a hidden column folds away before it leaves the layout (its CSS transition). */
const FOLD_MS = 380;

type Options = {
  api: SyncClient | null;
  /** What whoever uses the app may do with the table. */
  access: Access;
  allLeafColumns: Column[];
  visibleLeafColumns: Column[];
  /** The column with the tree's controls: it stays when all others are hidden. */
  treeColumnId: string | undefined;
  hiddenColumns: string[];
  setHiddenColumns: Dispatch<SetStateAction<string[]>>;
  /** Columns folding away (shown narrowing until they leave). */
  setDeletingCols: Dispatch<SetStateAction<Set<string>>>;
  showRowNumbers: boolean;
  setShowRowNumbers: (show: boolean) => void;
  showAddColumn: boolean;
  setShowAddColumn: (show: boolean) => void;
  undoHistory: UndoHistory;
  /** Closes the header menus a hide or show was picked in. */
  closeMenus: () => void;
  /**
   * Keeps the hidden list where the caller wants it (this device's own list, services/deviceViewConfig.ts);
   * without it, hiding is sent to the server as before.
   */
  persistHidden?: (ids: string[], hidden: boolean) => void;
};

/**
 * Which columns show: columns hidden and shown again (folding away smoothly; hidden attributes are this device's own list
 * (the synced list is only the fallback a device starts from)), '#' and the "+" column, Show all, Hide all except the tree. Each is an undo step.
 */
export function useColumnVisibility({
  api, access, allLeafColumns, visibleLeafColumns, treeColumnId, hiddenColumns, setHiddenColumns, setDeletingCols,
  showRowNumbers, setShowRowNumbers, showAddColumn, setShowAddColumn, undoHistory, closeMenus, persistHidden,
}: Options) {
  const hiddenColumnsRef = useRef(hiddenColumns);
  hiddenColumnsRef.current = hiddenColumns;
  const closeMenusRef = useRef(closeMenus);
  closeMenusRef.current = closeMenus;

  const columnNames = useCallback((ids: string[]) => (ids.length === 1
    ? `column "${allLeafColumns.find((col) => col.id === ids[0])?.label ?? ids[0]}"`
    : `${ids.length} columns`), [allLeafColumns]);

  /** Hides columns (they fold away, then leave the layout); no undo step. */
  const hideColumnsNow = useCallback((ids: string[]) => {
    if (!api || ids.length === 0) return;
    if (persistHidden) persistHidden(ids, true);
    else ids.forEach((id) => api.addHiddenColumn(id, access));
    setDeletingCols((d) => new Set([...d, ...ids]));
    setTimeout(() => {
      setHiddenColumns((h) => [...h, ...ids.filter((id) => !h.includes(id))]);
      setDeletingCols((d) => { const next = new Set(d); ids.forEach((id) => next.delete(id)); return next; });
    }, FOLD_MS);
  }, [api, access, setDeletingCols, setHiddenColumns, persistHidden]);
  const showColumnsNow = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setHiddenColumns((prev) => prev.filter((c) => !ids.includes(c)));
    if (persistHidden) persistHidden(ids, false);
    else ids.forEach((id) => api?.removeHiddenColumn(id));
  }, [api, setHiddenColumns, persistHidden]);

  /** Hide columns (an undo step); closes the column menu. */
  const hideColumns = useCallback((ids: string[]) => {
    const newly = ids.filter((id, index) => !hiddenColumnsRef.current.includes(id) && ids.indexOf(id) === index);
    hideColumnsNow(newly);
    if (newly.length > 0) {
      undoHistory.push({ label: `Hide ${columnNames(newly)}`, undo: () => showColumnsNow(newly), redo: () => hideColumnsNow(newly) });
    }
    closeMenusRef.current();
  }, [hideColumnsNow, showColumnsNow, columnNames, undoHistory]);
  const showColumns = useCallback((ids: string[]) => {
    const hidden = ids.filter((id) => hiddenColumnsRef.current.includes(id));
    showColumnsNow(hidden);
    if (hidden.length > 0) {
      undoHistory.push({ label: `Show ${columnNames(hidden)}`, undo: () => hideColumnsNow(hidden), redo: () => showColumnsNow(hidden) });
    }
  }, [hideColumnsNow, showColumnsNow, columnNames, undoHistory]);
  const showColumn = useCallback((id: string) => showColumns([id]), [showColumns]);

  /** '#' and the "+" column shown or hidden (an undo step each). */
  const showRowNumbersRef = useRef(showRowNumbers);
  showRowNumbersRef.current = showRowNumbers;
  const showAddColumnRef = useRef(showAddColumn);
  showAddColumnRef.current = showAddColumn;
  const setRowNumbersShown = useCallback((show: boolean) => {
    if (showRowNumbersRef.current === show) return;
    showRowNumbersRef.current = show;
    setShowRowNumbers(show);
    undoHistory.push({ label: `${show ? 'Show' : 'Hide'} row numbers`, undo: () => setShowRowNumbers(!show), redo: () => setShowRowNumbers(show) });
  }, [undoHistory, setShowRowNumbers]);
  const setAddColumnShown = useCallback((show: boolean) => {
    if (showAddColumnRef.current === show) return;
    showAddColumnRef.current = show;
    setShowAddColumn(show);
    undoHistory.push({ label: `${show ? 'Show' : 'Hide'} the + column`, undo: () => setShowAddColumn(!show), redo: () => setShowAddColumn(show) });
  }, [undoHistory, setShowAddColumn]);

  // Only this table's columns: hidden-column prefs are shared by every table, and other tables keep theirs.
  const showAllColumns = useCallback(() => {
    const own = new Set(allLeafColumns.map((col) => col.id));
    undoHistory.group('Show all columns', () => {
      showColumns(hiddenColumnsRef.current.filter((id) => own.has(id)));
      setRowNumbersShown(true);
      setAddColumnShown(true);
    });
    closeMenusRef.current();
  }, [allLeafColumns, undoHistory, showColumns, setRowNumbersShown, setAddColumnShown]);

  /** Only the tree column stays: every other column, '#' and the "+" column step aside (Show all brings them back). */
  const canHideAllExceptTree = visibleLeafColumns.length > 1 || showRowNumbers || showAddColumn;
  const hideAllExceptTree = useCallback(() => {
    undoHistory.group('Hide all columns except the tree', () => {
      hideColumns(visibleLeafColumns.filter((col) => col.id !== treeColumnId).map((col) => col.id));
      setRowNumbersShown(false);
      setAddColumnShown(false);
    });
    closeMenusRef.current();
  }, [hideColumns, visibleLeafColumns, treeColumnId, undoHistory, setRowNumbersShown, setAddColumnShown]);

  return {
    columnNames, hideColumns, showColumns, showColumn, setRowNumbersShown, setAddColumnShown, showAllColumns,
    canHideAllExceptTree, hideAllExceptTree,
  };
}
