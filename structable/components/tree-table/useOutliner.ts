'use client';

import { useLayoutEffect, useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { newId } from '../../utils/ids';
import { toast } from 'sonner';
import { NO_NAME, rowTitle } from './search';
import { FULL_NAME_COL_ID, PARENT_CHILD_FIELD_ID, relationshipIds, type Column, type TreeRow } from './columns';
import {
  childRelation,
  outlinerAvailability,
  outlinerCommand,
  planGroupIndent,
  planGroupOutdent,
  selectedSiblingGroup,
  ROOT_RELATION,
  relationBelow,
  siblingRelation,
  type OutlinerCommand,
  type RowRelation,
  type TreeEdit,
} from './outliner';
import type { OutlinerToolbarAction } from './OutlinerToolbar';
import type { AddRowPayload } from '../AddRowDialog';
import { applyChildEdits, childEditsForItem } from '../../services/rowTree';
import type { MoveDelta } from '../../services/rowOrder';
import type { SyncClient } from '../../services/syncClient';
import type { TableAccess } from './useTableAccess';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

export type EditingCell = { rowIndex: number; rowId: string; colId: string; value: string; stored?: unknown };
type CursorPos = { row: number; col: number };

type Deps = {
  api: SyncClient | null;
  access: TableAccess;
  /** Applies indent / outdent / move itself instead of moving nodes (e.g. the columns setup: columns and groups). */
  applyTreeEditInstead: ((edit: TreeEdit, description: string) => void) | null;
  tableId: string;
  treeRows: TreeRow[];
  rows: DataRow[];
  setRows: Dispatch<SetStateAction<DataRow[]>>;
  /** Undo step for a move of `itemId`: back as in `before` (its parents' children lists then), again as in `after`. */
  pushMoveUndo: (label: string, itemId: string, before: Map<string, string[]>, after: Map<string, string[]>) => void;
  /** The undo steps pushed in `push` undone / redone as one (Ctrl+Z once for a move of several nodes). */
  groupUndo: (label: string, push: () => void) => void;
  undoOrRedo: (direction: 'undo' | 'redo') => void;
  expandRows: (rowIds: string[]) => void;
  /** Applies a change to the rows at once, then slides the moved rows from where they were (rowMotion.ts). */
  animateRows: (update: () => void) => void;
  visibleLeafColumns: Column[];
  cursorPos: CursorPos | null;
  setCursorPos: (pos: CursorPos) => void;
  setSelectedKeys: (keys: string[]) => void;
  editingCell: EditingCell | null;
  setEditingCell: (cell: EditingCell | null) => void;
  /** Text currently typed in the open cell editor. */
  readEditorText: () => string | null;
  commitEdit: () => boolean;
  focusGrid: () => void;
  isCellEditable: (colId: string, rowId?: string) => boolean;
  selectedTreeRowIds: () => string[];
  toggleDone: (rowIds: string[]) => void;
  insertRow: (payload: AddRowPayload, relation: RowRelation | null) => void;
  openAddRowDialog: (relation: RowRelation) => void;
  /** Whether a new node under these parents (none: at the top level) has required attributes: it is made in the dialog, which asks for them. */
  asksForValues: (parentIds: string[]) => boolean;
  /** Whether these nodes may go under another (null: the top level), by the rules of their classes; says why not. */
  mayGoUnder: (parentId: string | null, rowIds: string[]) => boolean;
  moveRowBy: (rowId: string, delta: MoveDelta) => void;
  /** Put a top-level row after/before rows (one queued op; the server computes the key). */
  placeTopLevelRow: (rowId: string, afterId: string, beforeId: string) => void;
  /** Node the view is zoomed into (null = virtual root): where rows go when nothing is selected. */
  viewRootId: string | null;
  zoomIntoRow: (rowId: string) => void;
};

/**
 * Where the cursor goes once the tree re-renders: the row (under that parent; rowId null = the first row),
 * optionally reopening its editor.
 */
type PendingFocus = {
  rowId: string | null;
  parentId: string | null;
  colId: string | null;
  editValue: string | null;
  /** Nodes moved with it, still selected (another Tab moves them all again). */
  alsoSelectedIds?: string[];
};

/**
 * Outliner commands (add child/sibling, indent, outdent, move) from the keyboard and the touch toolbar.
 * Keeps keyboard focus on the row being worked on: the cursor follows it through tree changes,
 * and a command issued while typing reopens the editor on the resulting row.
 */
export function useOutliner(deps: Deps) {
  const { treeRows, editingCell, cursorPos, visibleLeafColumns } = deps;
  const pendingFocusRef = useRef<PendingFocus | null>(null);

  // Before the paint, in the same commit as the change: the cursor never shows on the row's old place first.
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const rowIndex = pending.rowId === null ? (treeRows.length > 0 ? 0 : -1) : findRowIndex(treeRows, pending.rowId, pending.parentId);
    if (rowIndex < 0) {
      if (pending.rowId === null) {
        deps.focusGrid();
        return;
      }
      logger.warn({ rowId: pending.rowId }, '[outliner] row is not visible in the tree (filtered or on another page)');
      deps.focusGrid();
      return;
    }
    const colIndex = Math.max(0, visibleLeafColumns.findIndex((col) => col.id === pending.colId));
    const colId = visibleLeafColumns[colIndex]?.id;
    if (!colId) return;
    const others = new Set(pending.alsoSelectedIds ?? []);
    const otherKeys = treeRows
      .filter((treeRow) => others.has(treeRow.rowId) && treeRow.parentId === treeRows[rowIndex].parentId && treeRow.rowId !== pending.rowId)
      .map((treeRow) => `cell:${treeRow.pathKey}:${colId}`);
    deps.setSelectedKeys([`cell:${treeRows[rowIndex].pathKey}:${colId}`, ...otherKeys]);
    deps.setCursorPos({ row: rowIndex, col: colIndex });
    const rowId = treeRows[rowIndex].rowId;
    if (pending.editValue !== null && colId === pending.colId && deps.isCellEditable(colId, rowId)) {
      deps.setEditingCell({ rowIndex, rowId, colId, value: pending.editValue });
    } else {
      deps.focusGrid();
    }
  }, [treeRows]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewRootRelation = deps.viewRootId ? childRelation([deps.viewRootId]) : ROOT_RELATION;

  /**
   * Put the cursor on `rowId` (null = first row) once the tree next re-renders, e.g. after zooming or adding
   * a node; `colId` defaults to the cursor's current column.
   */
  const focusAfterRender = (rowId: string | null, parentId: string | null, colId?: string) => {
    const column = colId ?? visibleLeafColumns[cursorPos?.col ?? -1]?.id ?? FULL_NAME_COL_ID;
    pendingFocusRef.current = { rowId, parentId, colId: column, editValue: null };
  };

  const childIdsOf = (rowId: string) =>
    relationshipIds(deps.rows.find((row) => String(row['id'] ?? '') === rowId), PARENT_CHILD_FIELD_ID);

  /** Where the selected nodes show (the first place of a node shown in two). */
  const selectedIndexes = () => deps.selectedTreeRowIds()
    .map((rowId) => treeRows.findIndex((treeRow) => treeRow.rowId === rowId))
    .filter((index) => index >= 0);

  const addNode = (relation: RowRelation, viaDialog: boolean) => {
    if (!deps.access.allowAdding(relation.parentIds)) return;
    if (viaDialog || deps.asksForValues(relation.parentIds)) {
      deps.openAddRowDialog(relation);
      return;
    }
    const id = newId();
    pendingFocusRef.current = { rowId: id, parentId: relation.parentIds[0] ?? null, colId: FULL_NAME_COL_ID, editValue: '' };
    deps.insertRow({ id, title: '' }, relation);
  };

  /**
   * Moves nodes as `edits` say, one after another (several selected nodes indented together: one step each, each
   * against the children lists the one before left). Shown at once, sent in order, undone as one.
   */
  const applyTreeEdits = (edits: TreeEdit[], description: string, focus: PendingFocus) => {
    const { api, tableId } = deps;
    if (deps.applyTreeEditInstead) {
      pendingFocusRef.current = focus;
      for (const edit of edits) deps.applyTreeEditInstead(edit, description);
      return;
    }
    if (!api || edits.length === 0) return;
    // Each step's lists before it: the lists as the steps before it left them.
    const working = new Map<string, string[]>();
    const listBefore = (parentId: string) => working.get(parentId) ?? childIdsOf(parentId);
    const steps = edits.map((edit) => {
      const before = new Map([...edit.childLists.keys()].map((parentId) => [parentId, listBefore(parentId)]));
      edit.childLists.forEach((ids, parentId) => working.set(parentId, ids));
      return { edit, before };
    });
    const updateRows = () => deps.setRows((prev) => [...edits].reverse().reduce(
      // Out to the top level: each right after the former parent, the last first, so they keep their order.
      (rowList, edit) => placeAfterParent(rowList, edit),
      prev.map((row) => {
        const childIds = working.get(String(row['id'] ?? ''));
        return childIds ? { ...row, [PARENT_CHILD_FIELD_ID]: childIds } : row;
      }),
    ));
    const newParentId = edits[0].newParentId;
    // Before the move: it renders at once (flushSync), and the cursor and selection follow in that same render.
    pendingFocusRef.current = focus;
    // Shown in the same frame as the key press (the new parent opened), then animated into place.
    deps.animateRows(() => {
      updateRows();
      if (newParentId) deps.expandRows([newParentId]);
    });
    const titleOf = (rowId: string) => {
      const row = deps.rows.find((candidate) => String(candidate['id'] ?? '') === rowId);
      return `"${row ? rowTitle(row) : NO_NAME}"`;
    };
    const label = `${description.replace(/ row$/, '')} ${edits.length === 1 ? titleOf(edits[0].rowId) : `${edits.length} nodes`}`;
    deps.groupUndo(label, () => {
      for (const { edit, before } of steps) deps.pushMoveUndo(label, edit.rowId, before, edit.childLists);
    });
    // One node after another, each against the lists as they were just before it (keeps their order).
    steps.reduce(
      (previous, { edit, before }) => previous.then(() => applyChildEdits(api, tableId,
        childEditsForItem(edit.rowId, edit.childLists, (parentId) => before.get(parentId) ?? childIdsOf(parentId)))),
      Promise.resolve(),
    ).catch((err: unknown) => showProblem(`Could not ${description.toLowerCase()}`, err));
    for (const { topLevelPlacement, rowId } of edits) {
      if (topLevelPlacement) deps.placeTopLevelRow(rowId, topLevelPlacement.afterId, topLevelPlacement.beforeId);
    }
  };

  /**
   * Run a command on the row at `rowIndex`. From the editor, a new child goes under the edited row (not the selection)
   * and `editValue` (the typed text) reopens the editor once the row has moved.
   */
  const run = (command: OutlinerCommand, rowIndex: number, colId: string | null, fromEditor: boolean, editValue: string | null): boolean => {
    const treeRow = treeRows[rowIndex];
    if (command.type === 'add') {
      if (command.kind === 'sibling') {
        addNode(treeRow ? siblingRelation(treeRows, rowIndex) : viewRootRelation, command.viaDialog);
        return true;
      }
      const parentIds = fromEditor && treeRow ? [treeRow.rowId] : deps.selectedTreeRowIds();
      // Nothing selected: a child of the view root (the zoomed node, or the virtual root = top level).
      const relation = parentIds.length > 0 ? childRelation(parentIds) : viewRootRelation;
      addNode(relation, command.viaDialog);
      return true;
    }
    if (!treeRow) return false;
    // Several nodes selected (not typing in one): they all move, together.
    const group = fromEditor ? [] : selectedSiblingGroup(treeRows, selectedIndexes(), rowIndex);
    const indexes = group.length > 1 ? group : [rowIndex];
    if (!deps.access.allow('edit', indexes.map((index) => treeRows[index].rowId))) return false;
    const edits = command.type === 'indent'
      ? planGroupIndent(treeRows, indexes, deps.rows, childIdsOf)
      : planGroupOutdent(treeRows, indexes, childIdsOf);
    if (!edits) {
      toast.info(command.type === 'indent' ? 'Nothing above to indent under.' : 'Already at the top of this view.');
      return false;
    }
    const [first] = edits;
    if (!deps.mayGoUnder(first.newParentId, edits.map((edit) => edit.rowId))) return false;
    const focus = { rowId: first.rowId, parentId: first.newParentId, colId, editValue, alsoSelectedIds: edits.map((edit) => edit.rowId) };
    applyTreeEdits(edits, command.type === 'indent' ? 'Indent row' : 'Outdent row', focus);
    return true;
  };

  /** Commit the open editor and return what was typed (the command then reopens it where the row lands). */
  const commitEditorText = (): string => {
    const text = deps.readEditorText() ?? editingCell?.value ?? '';
    deps.commitEdit();
    deps.focusGrid();
    return text;
  };

  const runFromEditor = (command: OutlinerCommand) => {
    if (!editingCell) return;
    const { rowIndex, colId } = editingCell;
    const text = commitEditorText();
    run(command, rowIndex, colId, true, command.type === 'add' ? null : text);
  };

  const runAtCursor = (command: OutlinerCommand) => {
    const rowIndex = cursorPos?.row ?? -1;
    run(command, rowIndex, visibleLeafColumns[cursorPos?.col ?? -1]?.id ?? null, false, null);
  };

  /** Run a command on one row (e.g. from its context menu): a new child goes under that row, not the selection. */
  const runOnRow = (command: OutlinerCommand, rowIndex: number) => {
    run(command, rowIndex, visibleLeafColumns[cursorPos?.col ?? -1]?.id ?? FULL_NAME_COL_ID, true, null);
  };

  /** Save the name being typed and start a new node on the line right below it (Enter in outliner style). */
  const addBelowFromEditor = () => {
    if (!editingCell) return;
    const { rowIndex } = editingCell;
    commitEditorText();
    addNode(treeRows[rowIndex] ? relationBelow(treeRows, rowIndex) : viewRootRelation, false);
  };

  /** Grid (not editing) key handler; true when the key was an outliner command. */
  const handleGridKey = (e: KeyboardEvent): boolean => {
    const command = outlinerCommand(e, false);
    if (!command) return false;
    e.preventDefault();
    runAtCursor(command);
    return true;
  };

  /** Cell-editor key handler; true when the key was an outliner command. */
  const handleEditorKey = (e: KeyboardEvent): boolean => {
    const command = outlinerCommand(e, true);
    if (!command) return false;
    e.preventDefault();
    runFromEditor(command);
    return true;
  };

  // ── Touch toolbar ────────────────────────────────────────────────────────────
  const toolbarRowIndex = editingCell?.rowIndex ?? cursorPos?.row ?? -1;
  const availability = outlinerAvailability(treeRows, toolbarRowIndex);
  const toolbarRowId = treeRows[toolbarRowIndex]?.rowId;
  const toolbarEnabled: Partial<Record<OutlinerToolbarAction, boolean>> = {
    'add-sibling': true,
    'add-child': true,
    'zoom-in': availability.row,
    indent: availability.indent,
    outdent: availability.outdent,
    'move-up': availability.moveUp,
    'move-down': availability.moveDown,
    'toggle-complete': availability.row && Boolean(deps.api),
    undo: true,
    redo: true,
    edit: availability.row && deps.isCellEditable(FULL_NAME_COL_ID, toolbarRowId),
  };

  const startEditingName = (rowIndex: number) => {
    const treeRow = treeRows[rowIndex];
    if (!treeRow) return;
    const value = treeRow.row[FULL_NAME_COL_ID];
    pendingFocusRef.current = null;
    const colIndex = visibleLeafColumns.findIndex((col) => col.id === FULL_NAME_COL_ID);
    if (colIndex < 0) return;
    deps.setSelectedKeys([`cell:${treeRow.pathKey}:${FULL_NAME_COL_ID}`]);
    deps.setCursorPos({ row: rowIndex, col: colIndex });
    deps.setEditingCell({ rowIndex, rowId: treeRow.rowId, colId: FULL_NAME_COL_ID, value: value == null ? '' : String(value) });
  };

  const onToolbarAction = (action: OutlinerToolbarAction) => {
    const editing = Boolean(editingCell);
    const runCommand = (command: OutlinerCommand) => (editing ? runFromEditor(command) : runAtCursor(command));
    switch (action) {
      case 'add-sibling': return runCommand({ type: 'add', kind: 'sibling', viaDialog: false });
      case 'add-child': return runCommand({ type: 'add', kind: 'child', viaDialog: false });
      case 'indent': return runCommand({ type: 'indent' });
      case 'outdent': return runCommand({ type: 'outdent' });
      case 'move-up':
      case 'move-down': {
        if (!toolbarRowId) return;
        if (editing) commitEditorText();
        deps.moveRowBy(toolbarRowId, action === 'move-up' ? -1 : 1);
        return;
      }
      case 'zoom-in': {
        if (!toolbarRowId) return;
        if (editing) commitEditorText();
        deps.zoomIntoRow(toolbarRowId);
        return;
      }
      case 'toggle-complete':
        if (editing) commitEditorText();
        deps.toggleDone(deps.selectedTreeRowIds());
        return;
      case 'undo':
      case 'redo': return deps.undoOrRedo(action);
      case 'edit': return startEditingName(toolbarRowIndex);
      case 'done': if (editing) commitEditorText(); return;
    }
  };

  return {
    focusAfterRender,
    runOnRow,
    handleGridKey,
    handleEditorKey,
    addBelowFromEditor,
    /** Start typing in the name of the displayed row `rowIndex` (caret at the end). */
    editNameAt: startEditingName,
    // Always offered on touch screens (CSS hides it for mouse users): adding works with nothing selected too.
    toolbar: { visible: true, enabled: toolbarEnabled, editing: Boolean(editingCell), onAction: onToolbarAction },
  };
}

/** Index of the displayed row `rowId`, preferring the occurrence under `parentId` (a row can show under several parents). */
function findRowIndex(treeRows: TreeRow[], rowId: string, parentId: string | null): number {
  const exact = treeRows.findIndex((treeRow) => treeRow.rowId === rowId && treeRow.parentId === parentId);
  return exact >= 0 ? exact : treeRows.findIndex((treeRow) => treeRow.rowId === rowId);
}

/** A row that became top level is listed right after its former parent, so it shows up next to it. */
function placeAfterParent(rows: DataRow[], edit: TreeEdit): DataRow[] {
  if (edit.newParentId !== null) return rows;
  const formerParentId = [...edit.childLists.keys()][0];
  const from = rows.findIndex((row) => String(row['id'] ?? '') === edit.rowId);
  if (from < 0) return rows;
  const without = [...rows.slice(0, from), ...rows.slice(from + 1)];
  const parentAt = without.findIndex((row) => String(row['id'] ?? '') === formerParentId);
  return parentAt < 0 ? rows : [...without.slice(0, parentAt + 1), rows[from], ...without.slice(parentAt + 1)];
}
