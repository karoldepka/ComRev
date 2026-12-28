import { Fragment, useCallback, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import type { DataRow, RemarkTarget } from '../../types/table';
import { CLASSES_COL_ID, NODE_REMARK_COLUMN_ID, PARENT_CHILD_FIELD_ID, type Column, type TreeRow } from './columns';
import type { ClassBadge } from './classBadges';
import { rowTitle, truncateText } from './search';
import ItemLink from '../ItemLink';
import { showProblem } from '../problemToast';
import { useAppClipboard } from '../../hooks/useAppClipboard';
import {
  appClipboard$, clipboardTitles, cutWasPasted, parentIdsOf, setAppClipboard, writeSystemClipboard, type NodeClipboard,
} from '../../services/appClipboard';
import { applyChildEdits, childIdsOf, copySubtrees, creationsOf, fetchAllRows, subtreeRows, wholeTableRowsNow } from '../../services/rowTree';
import { madeAt } from '../../services/lastTouched';
import type { SyncClient } from '../../services/syncClient';
import type { TableAccess } from './useTableAccess';
import { TABLES_TABLE_ID } from '../../services/nodeScope';
import { whyNotPlaced, withClassesHere } from './nesting';
import type { useNesting } from './useNesting';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';

type Options = {
  api: SyncClient | null;
  access: TableAccess;
  tableId: string;
  rows: DataRow[];
  /** The table's rows now (event handlers outlive renders). */
  rowsRef: { readonly current: DataRow[] };
  /** The displayed rows now (a duplicate lands under the parent its original shows under). */
  treeRowsRef: { readonly current: TreeRow[] };
  allLeafColumns: Column[];
  setRows: (update: (prev: DataRow[]) => DataRow[]) => void;
  setTotal: (update: (count: number) => number) => void;
  setCollapsedRowIds: (update: (prev: Set<string>) => Set<string>) => void;
  placeTopLevelRow: (rowId: string, afterId: string, beforeId: string) => void;
  moveRowsInto: (rowIds: string[], newParentId: string | null, allRows: DataRow[]) => boolean;
  /** Every row of the table as this device has it (read when this tab has not got them all). */
  wholeTableRows: (purpose: string) => Promise<DataRow[]>;
  /** Cursor and focus onto a node where it now shows (under `parentId`), `alsoSelectedIds` selected with it. */
  putCursorOnRow: (rowId: string, parentId?: string, alsoSelectedIds?: string[]) => void;
  pushCreatedUndo: (label: string, rowIds: string[]) => void;
  /** Saves a note pasted with its node (a ref: remarks are saved further down in the table). */
  putRemarkRef: { readonly current: (id: string, kind: 'note' | 'comment', body: string, targets: RemarkTarget[]) => void };
  rowClassBadges: (row: DataRow) => ClassBadge[];
  /** Why these nodes may not be copied here (a required value is missing), in words; null: they may. */
  whyNotCopied: (nodes: DataRow[]) => string | null;
  /** The classes new nodes get, and what may be under what. */
  classRules: Pick<ReturnType<typeof useNesting>, 'nesting' | 'told' | 'newClassIds'>;
};

const idOf = (row: DataRow) => String(row['id'] ?? '');

/**
 * The app clipboard of nodes: copy or cut nodes (with everything under them; also onto the system clipboard, so
 * they paste in any tab, window or browser), paste them inside another node (cut ones move), duplicate them.
 * What is pasted or duplicated gets the cursor and focus, all of it selected.
 */
export function useNodeClipboard({
  api, access, tableId, rows, rowsRef, treeRowsRef, allLeafColumns, setRows, setTotal, setCollapsedRowIds, placeTopLevelRow,
  moveRowsInto, wholeTableRows, putCursorOnRow, pushCreatedUndo, putRemarkRef, rowClassBadges,
  whyNotCopied, classRules: { nesting, told, newClassIds },
}: Options) {
  const appClipboard = useAppClipboard();
  /** Nodes cut and not yet pasted (shown faded until then). */
  const cutRowIds = useMemo(
    () => new Set(appClipboard?.mode === 'cut' && appClipboard.tableId === tableId ? appClipboard.rootIds : []),
    [appClipboard, tableId],
  );
  // A cut pasted elsewhere (another tab, browser or device) moved its nodes: they no longer wait (nor look muted).
  useEffect(() => {
    if (appClipboard?.mode === 'cut' && appClipboard.tableId === tableId && cutWasPasted(appClipboard, rows)) setAppClipboard(null);
  }, [appClipboard, rows, tableId]);

  /** "Paste … inside" for menus (null when the clipboard is empty). */
  const pasteLabel = appClipboard
    ? `Paste ${appClipboard.rootIds.length === 1
      ? `"${truncateText(rowTitle(appClipboard.nodes.find((node) => idOf(node) === appClipboard.rootIds[0]) ?? {}), 30)}"`
      : `${appClipboard.rootIds.length} nodes`} inside`
    : null;

  /**
   * Put `rowIds` (with everything under them) on the app clipboard and on the system clipboard (so they
   * paste in any tab, window or browser); other apps get their names. Synchronous until the clipboard
   * write has started: browsers allow it only during the key press / click.
   */
  const copyNodes = useCallback((rowIds: string[], mode: NodeClipboard['mode']) => {
    if (!api || rowIds.length === 0 || (mode === 'cut' && !access.allow('edit', rowIds))) return;
    const content = (async () => {
      let source = rowsRef.current;
      let { nodes, complete } = subtreeRows(source, rowIds);
      // A child on another page: read the whole table (offline: this device's copy).
      if (!complete) {
        source = await fetchAllRows(api, tableId);
        ({ nodes } = subtreeRows(source, rowIds));
      }
      const clipboard: NodeClipboard = {
        mode, tableId, rootIds: rowIds, nodes, when: Date.now(),
        ...(mode === 'cut' ? { parentIdsAtCut: parentIdsOf(source, rowIds) } : {}),
      };
      return { clipboard, titles: clipboardTitles(clipboard, rowTitle) };
    })();
    writeSystemClipboard(content);
    content
      .then(({ clipboard, titles }) => {
        setAppClipboard(clipboard);
        const what = rowIds.length === 1 ? `"${titles[0] ?? ''}"` : `${rowIds.length} nodes`;
        toast.success(`${mode === 'cut' ? 'Cut' : 'Copied'} ${what}. Paste inside a node with Ctrl+V (or its menu), in any tab.`, { id: 'app-clipboard' });
      })
      .catch((error: unknown) => {
        logger.error({ error: String(error), rowIds }, 'clipboard: could not read the nodes to copy');
        showProblem(`Could not ${mode} the nodes`, error);
      });
  }, [api, access, tableId, rowsRef]);

  /**
   * Fresh copies of `rootIds` (with everything under them, from `nodes`) under `parentId` (null: the top level),
   * right after `afterId` ('' = first): shown at once, then queued.
   */
  const addCopies = useCallback((nodes: DataRow[], rootIds: string[], parentId: string | null, afterId: string) => {
    // Matrix cells are their own records.
    const skip = new Set([
      ...allLeafColumns.filter((col) => col.matrix).map((col) => col.id),
      ...(tableId === TABLES_TABLE_ID ? [CLASSES_COL_ID] : []),
    ]);
    const copy = copySubtrees(nodes, rootIds, newId, skip);
    const now = new Date().toISOString();
    const created: DataRow[] = copy.rows.map((row) => ({ ...row, when_created: now }));
    const shown = created.map((row) => ({ ...row, ...madeAt(now) }));
    setRows((prev) => {
      const withParent = parentId === null ? prev : prev.map((row) => {
        if (idOf(row) !== parentId) return row;
        const children = childIdsOf(row);
        const at = afterId ? children.indexOf(afterId) + 1 : 0;
        return { ...row, [PARENT_CHILD_FIELD_ID]: [...children.slice(0, at), ...copy.rootIds, ...children.slice(at)] };
      });
      // Top level: the copies show right after `afterId` until the server's order arrives.
      const after = parentId === null && afterId ? withParent.findIndex((row) => idOf(row) === afterId) : -1;
      return after < 0 ? [...withParent, ...shown] : [...withParent.slice(0, after + 1), ...shown, ...withParent.slice(after + 1)];
    });
    setTotal((count) => count + created.length);
    const { creations, places } = creationsOf(created, copy.rootIds, parentId, afterId);
    for (const { row: { id, [PARENT_CHILD_FIELD_ID]: _children, ...values }, under } of creations) {
      api?.createRow(tableId, String(id), values, under)
        .catch((error: unknown) => logger.error({ error: String(error), rowId: id }, 'copy: could not queue a copied node'));
    }
    if (api) {
      applyChildEdits(api, tableId, places)
        .catch((error: unknown) => logger.error({ error: String(error), places: places.length }, 'copy: could not queue the further places of copied nodes'));
    }
    if (parentId === null) copy.rootIds.forEach((rootId, at) => placeTopLevelRow(rootId, copy.rootIds[at - 1] ?? afterId, ''));
    return { rootIds: copy.rootIds, ids: created.map(idOf), idOfCopy: copy.idOfCopy };
  }, [api, tableId, allLeafColumns, placeTopLevelRow, setRows, setTotal]);

  /** Whether these nodes (with the classes they will have) may be copied under `parent`; says why when not. */
  const mayCopy = useCallback((nodes: DataRow[], rootIds: string[], parent: DataRow | undefined): boolean => {
    const reason = whyNotCopied(nodes);
    if (reason) toast.warning(reason, { id: 'required-value' });
    return reason === null && told(whyNotPlaced(nesting, parent, nodes, rootIds));
  }, [whyNotCopied, nesting, told]);

  /** Notes of copied nodes onto their copies (queued after them; undoing the paste takes both away). */
  const addCopiedNotes = useCallback((clipboard: NodeClipboard, idOfCopy: ReadonlyMap<string, string>) => {
    for (const [nodeId, body] of Object.entries(clipboard.notes ?? {})) {
      const rowId = idOfCopy.get(nodeId);
      if (rowId) putRemarkRef.current(newId(), 'note', body, [{ row_id: rowId, column_id: NODE_REMARK_COLUMN_ID }]);
    }
  }, [putRemarkRef]);

  /** Paste inside `targetId` (as its last children): cut nodes move, copied ones are copied. */
  const pasteInside = useCallback((targetId: string, clipboard: NodeClipboard | null = appClipboard$.value) => {
    if (!api || !clipboard) return;
    if (clipboard.mode === 'cut') {
      if (clipboard.tableId !== tableId) {
        toast.info('A cut node can only be pasted in its own table for now; copy it to paste it here.');
        return;
      }
      // The cut nodes' old parents may be outside this view (cut in another zoom, page or tab): without them the
      // nodes would be added here and stay there too.
      setAppClipboard(null);
      const move = (allRows: DataRow[]) => { if (!moveRowsInto(clipboard.rootIds, targetId, allRows)) setAppClipboard(clipboard); };
      // At once from this tab's copy of the table (the move is applied locally, then sent); else from the device's.
      const now = wholeTableRowsNow(api, tableId, rowsRef.current);
      if (now) move(now);
      else void wholeTableRows('paste cut nodes').then(move);
      return;
    }
    const target = rowsRef.current.find((row) => idOf(row) === targetId);
    if (!target) return;
    // In another table the copies take the classes of new nodes there; so do nodes without any said (a pasted list).
    const nodes = withClassesHere(clipboard.nodes, clipboard.rootIds, target, clipboard.tableId !== tableId, newClassIds);
    if (!mayCopy(nodes, clipboard.rootIds, target)) return;
    const existingChildren = childIdsOf(target);
    const copy = addCopies(nodes, clipboard.rootIds, targetId, existingChildren[existingChildren.length - 1] ?? '');
    addCopiedNotes(clipboard, copy.idOfCopy);
    setCollapsedRowIds((prev) => { const next = new Set(prev); next.delete(targetId); return next; });
    const pasted = `Paste ${copy.ids.length === 1 ? 'a node' : `${copy.ids.length} nodes`} inside "${rowTitle(target)}"`;
    pushCreatedUndo(pasted, copy.ids);
    putCursorOnRow(copy.rootIds[0], targetId, copy.rootIds);
  }, [api, tableId, rowsRef, moveRowsInto, wholeTableRows, newClassIds, mayCopy, addCopies, addCopiedNotes, setCollapsedRowIds, putCursorOnRow, pushCreatedUndo]);

  /**
   * Duplicate nodes (with everything under them), Workflowy style: each copy lands right below its original,
   * under the same parent (the one it shows under here). From this device's copy of the table, at once.
   */
  const duplicateNodes = useCallback((rowIds: string[]) => {
    if (!api || rowIds.length === 0) return;
    if (!access.allowAdding(rowIds.map((rowId) => treeRowsRef.current.find((treeRow) => treeRow.rowId === rowId)?.parentId ?? null))) return;
    const duplicate = (allRows: DataRow[]) => {
      const { nodes } = subtreeRows(allRows, rowIds);
      const parentOf = (rowId: string) => treeRowsRef.current.find((treeRow) => treeRow.rowId === rowId)?.parentId;
      if (!rowIds.every((rowId) => mayCopy(nodes, [rowId], allRows.find((row) => idOf(row) === parentOf(rowId))))) return;
      const created: string[] = [];
      const copyIds: string[] = [];
      let firstCopy: { rowId: string; parentId: string | undefined } | null = null;
      for (const rowId of rowIds) {
        const shown = treeRowsRef.current.find((treeRow) => treeRow.rowId === rowId);
        const parentId = shown?.parentId ?? null;
        const copy = addCopies(nodes, [rowId], parentId, rowId);
        created.push(...copy.ids);
        copyIds.push(...copy.rootIds);
        firstCopy ??= { rowId: copy.rootIds[0], parentId: parentId ?? undefined };
      }
      const what = rowIds.length === 1 ? `"${rowTitle(nodes[0] ?? {})}"` : `${rowIds.length} nodes`;
      pushCreatedUndo(`Duplicate ${what}`, created);
      if (firstCopy) putCursorOnRow(firstCopy.rowId, firstCopy.parentId, copyIds);
    };
    const now = wholeTableRowsNow(api, tableId, rowsRef.current);
    if (now) duplicate(now);
    else void wholeTableRows('duplicate nodes').then(duplicate);
  }, [api, access, tableId, rowsRef, treeRowsRef, mayCopy, addCopies, wholeTableRows, pushCreatedUndo, putCursorOnRow]);

  const parentNow = useCallback((parentId: string | null) => (parentId === null ? undefined : rowsRef.current.find((row) => idOf(row) === parentId)), [rowsRef]);
  /** The nodes `importNodes` would make there: with the classes they get. */
  const nodesAsMade = useCallback((clipboard: NodeClipboard, parentId: string | null): DataRow[] =>
    withClassesHere(clipboard.nodes, clipboard.rootIds, parentNow(parentId), false, newClassIds), [parentNow, newClassIds]);

  /**
   * Nodes brought in from a file (services/importFile.ts) or found by the AI fill: the last children of `parentId`, or
   * after the last node shown at the top level (null); one undoable step, the cursor on the first and all of them
   * selected. The new nodes' ids, in order.
   */
  const importNodes = useCallback((clipboard: NodeClipboard, parentId: string | null, label: string): string[] => {
    if (!api || !access.allowAdding([parentId])) return [];
    const parent = parentNow(parentId);
    const afterId = parent
      ? childIdsOf(parent).at(-1) ?? ''
      : treeRowsRef.current.filter((treeRow) => treeRow.depth === 0).at(-1)?.rowId ?? '';
    const copy = addCopies(nodesAsMade(clipboard, parentId), clipboard.rootIds, parent ? parentId : null, afterId);
    addCopiedNotes(clipboard, copy.idOfCopy);
    pushCreatedUndo(label, copy.ids);
    putCursorOnRow(copy.rootIds[0], parent ? parentId ?? undefined : undefined, copy.rootIds);
    return copy.rootIds;
  }, [api, access, parentNow, nodesAsMade, treeRowsRef, addCopies, addCopiedNotes, pushCreatedUndo, putCursorOnRow]);

  /**
   * Paste, but first warn when the target already has a pasted node (the same node, or, for a copy, a child of the
   * same name; a cut node moving next to a namesake makes no duplicate): the warning links to what is there and
   * offers "Paste anyway".
   */
  const pasteInsideChecked = (targetId: string, clipboard: NodeClipboard | null = appClipboard$.value) => {
    if (!clipboard || !access.allowAdding([targetId])) return;
    const rowById = new Map(rowsRef.current.map((row) => [idOf(row), row]));
    const target = rowById.get(targetId);
    const children = (target ? childIdsOf(target) : []).map((id) => rowById.get(id)).filter((row): row is DataRow => Boolean(row));
    const nameKey = (row: DataRow) => rowTitle(row).trim().toLowerCase();
    const pastedIds = new Set(clipboard.rootIds);
    const copiedNodes = clipboard.mode === 'copy' ? clipboard.nodes.filter((node) => pastedIds.has(idOf(node))) : [];
    const pastedNames = new Set(copiedNodes.map(nameKey));
    const existing = children.filter((child) => pastedIds.has(idOf(child)) || pastedNames.has(nameKey(child)));
    if (!target || existing.length === 0) {
      pasteInside(targetId, clipboard);
      return;
    }
    toast.warning(
      <span className="toast-item-links">
        “{truncateText(rowTitle(target), 40)}” already has{' '}
        {existing.map((row, index) => (
          <Fragment key={idOf(row)}>
            {index > 0 && ', '}
            <ItemLink tableId={tableId} rowId={idOf(row)} title={rowTitle(row)} badges={rowClassBadges(row)} />
          </Fragment>
        ))}
      </span>,
      { id: 'paste-duplicate', duration: 15_000, action: { label: 'Paste anyway', onClick: () => pasteInside(targetId, clipboard) } },
    );
  };

  return { appClipboard, cutRowIds, pasteLabel, copyNodes, duplicateNodes, pasteInsideChecked, importNodes, nodesAsMade };
}
