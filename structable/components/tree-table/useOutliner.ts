'use client';

import { useEffect, useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import { errMsg } from './dom';
import { FULL_NAME_COL_ID, PARENT_CHILD_FIELD_ID, relationshipIds, type Column, type TreeRow } from './columns';
import {
  childRelation,
  outlinerAvailability,
  outlinerCommand,
  planIndent,
  planOutdent,
  ROOT_RELATION,
  siblingRelation,
  type OutlinerCommand,
  type RowRelation,
  type TreeEdit,
} from './outliner';
import type { OutlinerToolbarAction } from './OutlinerToolbar';
import type { AddRowPayload } from '../AddRowDialog';
import { applyMove } from '../../services/rowTree';
import { POSITION_FIELD, type MoveDelta } from '../../services/rowOrder';
import type { SyncClient } from '../../services/syncClient';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';

export type EditingCell = { rowIndex: number; rowId: string; colId: string; value: string };
type CursorPos = { row: number; col: number };

type Deps = {
  api: SyncClient | null;
  tableId: string;
  treeRows: TreeRow[];
  rows: DataRow[];
  setRows: Dispatch<SetStateAction<DataRow[]>>;
  recordChange: (description: string) => void;
  expandRows: (rowIds: string[]) => void;
  visibleLeafColumns: Column[];
  cursorPos: CursorPos | null;
  setCursorPos: (pos: CursorPos) => void;
  setSelectedKeys: (keys: string[]) => void;
  editingCell: EditingCell | null;
  setEditingCell: (cell: EditingCell | null) => void;
  /** Text currently typed in the open cell editor. */
  readEditorText: () => string | null;
  commitEdit: () => void;
  focusGrid: () => void;
  isCellEditable: (colId: string, rowId?: string) => boolean;
  selectedTreeRowIds: () => string[];
  insertRow: (payload: AddRowPayload, relation: RowRelation | null) => void;
  openAddRowDialog: (relation: RowRelation) => void;
  moveRowBy: (rowId: string, delta: MoveDelta) => void;
};

/** Where the cursor goes once the tree re-renders: the row (under that parent), optionally reopening its editor. */
type PendingFocus = { rowId: string; parentId: string | null; colId: string | null; editValue: string | null };

/**
 * Outliner commands (add child/sibling, indent, outdent, move) from the keyboard and the touch toolbar.
 * Keeps keyboard focus on the row being worked on: the cursor follows it through tree changes,
 * and a command issued while typing reopens the editor on the resulting row.
 */
export function useOutliner(deps: Deps) {
  const { treeRows, editingCell, cursorPos, visibleLeafColumns } = deps;
  const pendingFocusRef = useRef<PendingFocus | null>(null);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const rowIndex = findRowIndex(treeRows, pending.rowId, pending.parentId);
    if (rowIndex < 0) {
      logger.warn({ rowId: pending.rowId }, '[outliner] row is not visible in the tree (filtered or on another page)');
      deps.focusGrid();
      return;
    }
    const colIndex = Math.max(0, visibleLeafColumns.findIndex((col) => col.id === pending.colId));
    const colId = visibleLeafColumns[colIndex]?.id;
    if (!colId) return;
    deps.setSelectedKeys([`cell:${rowIndex}:${colId}`]);
    deps.setCursorPos({ row: rowIndex, col: colIndex });
    if (pending.editValue !== null && colId === pending.colId && deps.isCellEditable(colId, pending.rowId)) {
      deps.setEditingCell({ rowIndex, rowId: pending.rowId, colId, value: pending.editValue });
    } else {
      deps.focusGrid();
    }
  }, [treeRows]); // eslint-disable-line react-hooks/exhaustive-deps

  const childIdsOf = (rowId: string) =>
    relationshipIds(deps.rows.find((row) => String(row['id'] ?? '') === rowId), PARENT_CHILD_FIELD_ID);

  const addNode = (relation: RowRelation, viaDialog: boolean) => {
    if (viaDialog) {
      deps.openAddRowDialog(relation);
      return;
    }
    const id = nanoid();
    pendingFocusRef.current = { rowId: id, parentId: relation.parentIds[0] ?? null, colId: FULL_NAME_COL_ID, editValue: '' };
    deps.insertRow({ id, title: '' }, relation);
  };

  const applyTreeEdit = (edit: TreeEdit, description: string, focus: PendingFocus) => {
    const { api, tableId } = deps;
    if (!api) return;
    deps.setRows((prev) => placeAfterParent(prev.map((row) => {
      const id = String(row['id'] ?? '');
      const childIds = edit.childLists.get(id);
      const withChildren = childIds ? { ...row, [PARENT_CHILD_FIELD_ID]: childIds } : row;
      return id === edit.rowId && edit.position ? { ...withChildren, [POSITION_FIELD]: edit.position } : withChildren;
    }), edit));
    if (edit.newParentId) deps.expandRows([edit.newParentId]);
    deps.recordChange(description);
    pendingFocusRef.current = focus;
    applyMove(api, tableId, edit.childLists, edit.newParentId)
      .catch((err: unknown) => toast.error(`Failed to ${description.toLowerCase()}: ${errMsg(err)}`));
    if (edit.position) {
      api.upsertCellValue(edit.rowId, POSITION_FIELD, edit.position, tableId)
        .catch((err: unknown) => toast.error(`Failed to save row order: ${errMsg(err)}`));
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
        addNode(treeRow ? siblingRelation(treeRows, rowIndex) : ROOT_RELATION, command.viaDialog);
        return true;
      }
      const parentIds = fromEditor && treeRow ? [treeRow.rowId] : deps.selectedTreeRowIds();
      const relation = childRelation(parentIds);
      if (relation.parentIds.length === 0) {
        toast.info('Select one or more rows before adding a child.');
        return false;
      }
      addNode(relation, command.viaDialog);
      return true;
    }
    if (!treeRow) return false;
    const edit = command.type === 'indent'
      ? planIndent(treeRows, rowIndex, deps.rows, childIdsOf)
      : planOutdent(treeRows, rowIndex, childIdsOf);
    if (!edit) {
      toast.info(command.type === 'indent' ? 'Nothing above to indent under.' : 'Already at the top level.');
      return false;
    }
    const focus = { rowId: edit.rowId, parentId: edit.newParentId, colId, editValue };
    applyTreeEdit(edit, command.type === 'indent' ? 'Indent row' : 'Outdent row', focus);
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
    'add-child': availability.row,
    indent: availability.indent,
    outdent: availability.outdent,
    'move-up': availability.moveUp,
    'move-down': availability.moveDown,
    edit: availability.row && deps.isCellEditable(FULL_NAME_COL_ID, toolbarRowId),
  };

  const startEditingName = (rowIndex: number) => {
    const treeRow = treeRows[rowIndex];
    if (!treeRow) return;
    const value = treeRow.row[FULL_NAME_COL_ID];
    pendingFocusRef.current = null;
    const colIndex = visibleLeafColumns.findIndex((col) => col.id === FULL_NAME_COL_ID);
    if (colIndex < 0) return;
    deps.setSelectedKeys([`cell:${rowIndex}:${FULL_NAME_COL_ID}`]);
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
      case 'edit': return startEditingName(toolbarRowIndex);
      case 'done': if (editing) commitEditorText(); return;
    }
  };

  return {
    handleGridKey,
    handleEditorKey,
    toolbar: { visible: toolbarRowIndex >= 0 && toolbarRowIndex < treeRows.length, enabled: toolbarEnabled, editing: Boolean(editingCell), onAction: onToolbarAction },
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
