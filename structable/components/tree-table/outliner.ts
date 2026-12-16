/**
 * Tree-outliner model on top of the sheet-like grid.
 *
 * Arrows / Enter keep their sheet meaning (move, edit). Tab / Shift+Tab are outliner keys (indent / outdent),
 * as in outliners; the other commands use combos sheets leave free:
 *
 *   Ctrl/Cmd+Enter          new sibling below          (inline: start typing its Full Name)
 *   Ctrl/Cmd+Alt+Enter      new child                  (…+Shift on either: through the Add-row dialog)
 *   Tab / Shift+Tab         indent / outdent           (also while editing a cell)
 *   Ctrl/Cmd+]  Ctrl/Cmd+[  indent / outdent           (also while editing a cell)
 *   Alt+Shift+→ / ←         indent / outdent           (grid only: in text it selects by word on macOS)
 *   Alt+→ / Alt+←           zoom into the row / out to its parent (grid only; the view root is in the URL)
 *
 * Alt+Enter alone is NOT an outliner command — it stays the cell/node context menu.
 * On touch screens the same commands come from OutlinerToolbar.
 */
import { appendUniqueId, insertIdAfter, type TreeRow } from './columns';
import { descendantIds } from '../../services/rowTree';
import type { DataRow } from '../../types/table';

/** Where a new row goes: under these parents, optionally right after a sibling (and before the next one). */
export type RowRelation = {
  parentIds: string[];
  afterSiblingId?: string | null;
  beforeSiblingId?: string | null;
};

export type AddNodeKind = 'child' | 'sibling';

export type OutlinerCommand =
  | { type: 'add'; kind: AddNodeKind; viaDialog: boolean }
  | { type: 'indent' }
  | { type: 'outdent' };

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

export const SHORTCUT_HINTS = {
  newItem: 'Ctrl+Alt+N',
  addChild: 'Ctrl+Alt+Enter (with Shift: dialog)',
  addSibling: 'Ctrl+Enter (with Shift: dialog)',
  indent: 'Tab, Ctrl+] or Alt+Shift+→',
  outdent: 'Shift+Tab, Ctrl+[ or Alt+Shift+←',
  moveUp: 'Alt+↑',
  moveDown: 'Alt+↓',
  zoomIn: 'Alt+→',
  toggleTimer: 'Alt+T',
  toggleDone: 'Alt+X',
  moveInto: 'Ctrl+Shift+M',
  addExistingChild: 'Alt+Shift+A',
  share: 'Alt+S',
  duplicate: 'Ctrl+Shift+D',
  copy: 'Ctrl+C',
  cut: 'Ctrl+X',
  pasteInside: 'Ctrl+V',
  zoomOut: 'Alt+← or browser Back',
  collapse: '- or Ctrl+Alt+←',
  expand: '= or Ctrl+Alt+→',
  collapseAll: 'Alt+- or Ctrl+Alt+Shift+←',
  expandAll: 'Alt+= or Ctrl+Alt+Shift+→',
  undo: 'Ctrl+Z',
  redo: 'Ctrl+Y or Ctrl+Shift+Z',
} as const;

/** The outliner command for a key press; `inEditor` = typing in a cell (text-editing keys stay text keys). */
export function outlinerCommand(e: KeyLike, inEditor: boolean): OutlinerCommand | null {
  const modifier = e.ctrlKey || e.metaKey;
  if (e.key === 'Tab' && !modifier && !e.altKey) return { type: e.shiftKey ? 'outdent' : 'indent' };
  if (e.key === 'Enter' && modifier) return { type: 'add', kind: e.altKey ? 'child' : 'sibling', viaDialog: e.shiftKey };
  if (modifier && !e.altKey && (e.key === ']' || e.key === '[')) return { type: e.key === ']' ? 'indent' : 'outdent' };
  if (!inEditor && e.altKey && e.shiftKey && !modifier && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    return { type: e.key === 'ArrowRight' ? 'indent' : 'outdent' };
  }
  return null;
}

export const ROOT_RELATION: RowRelation = { parentIds: [] };

export function childRelation(parentIds: string[]): RowRelation {
  return { parentIds: [...new Set(parentIds)].filter(Boolean) };
}

/** `ids` (a parent's children) with `id` placed as `relation` says: after a sibling, else before one, else last. */
export function childListWith(ids: string[], relation: RowRelation, id: string): string[] {
  if (relation.afterSiblingId) return insertIdAfter(ids, relation.afterSiblingId, id);
  const before = relation.beforeSiblingId ? ids.indexOf(relation.beforeSiblingId) : -1;
  if (before < 0) return appendUniqueId(ids, id);
  const withoutId = ids.filter((candidate) => candidate !== id);
  const at = withoutId.indexOf(relation.beforeSiblingId!);
  return [...withoutId.slice(0, at), id, ...withoutId.slice(at)];
}

/**
 * Where a node added from `treeRows[index]` with Enter goes: on the line right below it, as in Workflowy (the
 * first child of an expanded node with children, else its next sibling).
 */
export function relationBelow(treeRows: TreeRow[], index: number): RowRelation {
  const treeRow = treeRows[index];
  if (treeRow.hasChildren && treeRow.isExpanded) {
    return { parentIds: [treeRow.rowId], afterSiblingId: null, beforeSiblingId: treeRow.childIds[0] ?? null };
  }
  return siblingRelation(treeRows, index);
}

/** Right after `treeRows[index]` under the same parent (and before its next sibling). */
export function siblingRelation(treeRows: TreeRow[], index: number): RowRelation {
  const treeRow = treeRows[index];
  const beforeSiblingId = nextSiblingId(treeRows, index);
  if (treeRow.parentId) return { parentIds: [treeRow.parentId], afterSiblingId: treeRow.rowId, beforeSiblingId };
  return { parentIds: [], afterSiblingId: treeRow.rowId, beforeSiblingId };
}

function nextSiblingId(treeRows: TreeRow[], index: number): string | null {
  const next = nextSiblingIndex(treeRows, index);
  return next >= 0 ? treeRows[next].rowId : null;
}

// ── Indent / outdent ─────────────────────────────────────────────────────────

/** A tree restructure: parent → its new child list; a row that becomes top level is placed after/before rows. */
export type TreeEdit = {
  rowId: string;
  /** The parent the row ends up under (null = top level); written first so a partial failure never orphans the row. */
  newParentId: string | null;
  childLists: Map<string, string[]>;
  topLevelPlacement: { afterId: string; beforeId: string } | null;
};

type ChildIdsOf = (rowId: string) => string[];

/** Index of the row's previous sibling in display order, or -1. */
function previousSiblingIndex(treeRows: TreeRow[], index: number): number {
  const { depth, parentId } = treeRows[index];
  for (let i = index - 1; i >= 0; i--) {
    if (treeRows[i].depth < depth) return -1;
    if (treeRows[i].depth === depth && treeRows[i].parentId === parentId) return i;
  }
  return -1;
}

const parentPathOf = (pathKey: string): string => {
  const slash = pathKey.lastIndexOf('/');
  return slash < 0 ? '' : pathKey.slice(0, slash);
};

/** `treeRow` and its displayed siblings (same parent occurrence: a node can show under several parents), in display order. */
export function siblingTreeRows(treeRows: TreeRow[], treeRow: TreeRow): TreeRow[] {
  const parentPath = parentPathOf(treeRow.pathKey);
  return treeRows.filter((candidate) => candidate.depth === treeRow.depth && parentPathOf(candidate.pathKey) === parentPath);
}

/** Index of the row's next sibling in display order, or -1. */
function nextSiblingIndex(treeRows: TreeRow[], index: number): number {
  const { depth, parentId } = treeRows[index];
  for (let i = index + 1; i < treeRows.length; i++) {
    if (treeRows[i].depth < depth) return -1;
    if (treeRows[i].depth === depth && treeRows[i].parentId === parentId) return i;
  }
  return -1;
}

/** What the outliner can do with `treeRows[index]` (cheap: for enabling toolbar buttons on every render). */
export function outlinerAvailability(treeRows: TreeRow[], index: number) {
  const treeRow = treeRows[index];
  if (!treeRow) return { row: false, indent: false, outdent: false, moveUp: false, moveDown: false };
  return {
    row: true,
    indent: previousSiblingIndex(treeRows, index) >= 0,
    // Depth 0 is the top of the view (a zoomed view's top rows still have the zoomed node as parent).
    outdent: treeRow.depth > 0,
    moveUp: previousSiblingIndex(treeRows, index) >= 0,
    moveDown: nextSiblingIndex(treeRows, index) >= 0,
  };
}

/** Index of the displayed parent of `treeRows[index]`, or -1 at top level. */
function parentIndex(treeRows: TreeRow[], index: number): number {
  const { depth } = treeRows[index];
  for (let i = index - 1; i >= 0; i--) if (treeRows[i].depth === depth - 1) return i;
  return -1;
}

/** Where a row lands at the top level right after the top-level row at `index`: after it, before the next one. */
function topLevelPlacementAfter(treeRows: TreeRow[], index: number): { afterId: string; beforeId: string } {
  const nextTopLevel = treeRows.slice(index + 1).find((treeRow) => treeRow.depth === 0);
  return { afterId: treeRows[index].rowId, beforeId: nextTopLevel?.rowId ?? '' };
}

/** Make the row the last child of its previous sibling. Null when there is no previous sibling. */
export function planIndent(treeRows: TreeRow[], index: number, rows: DataRow[], childIdsOf: ChildIdsOf): TreeEdit | null {
  const treeRow = treeRows[index];
  const siblingIdx = treeRow ? previousSiblingIndex(treeRows, index) : -1;
  if (siblingIdx < 0) return null;
  const newParentId = treeRows[siblingIdx].rowId;
  if (descendantIds(rows, treeRow.rowId).has(newParentId)) return null;
  const childLists = new Map([[newParentId, appendUniqueId(childIdsOf(newParentId), treeRow.rowId)]]);
  if (treeRow.parentId) {
    childLists.set(treeRow.parentId, childIdsOf(treeRow.parentId).filter((id) => id !== treeRow.rowId));
  }
  return { rowId: treeRow.rowId, newParentId, childLists, topLevelPlacement: null };
}

/** Move the row up one level, right after its current parent. Null at top level. */
export function planOutdent(treeRows: TreeRow[], index: number, childIdsOf: ChildIdsOf): TreeEdit | null {
  const treeRow = treeRows[index];
  if (!treeRow?.parentId) return null;
  const parentIdx = parentIndex(treeRows, index);
  if (parentIdx < 0) return null;
  const parentId = treeRow.parentId;
  const grandparentId = treeRows[parentIdx].parentId;
  const childLists = new Map([[parentId, childIdsOf(parentId).filter((id) => id !== treeRow.rowId)]]);
  if (grandparentId) {
    childLists.set(grandparentId, insertIdAfter(childIdsOf(grandparentId), parentId, treeRow.rowId));
    return { rowId: treeRow.rowId, newParentId: grandparentId, childLists, topLevelPlacement: null };
  }
  return { rowId: treeRow.rowId, newParentId: null, childLists, topLevelPlacement: topLevelPlacementAfter(treeRows, parentIdx) };
}
