'use client';

import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { fetchDeletedRows, nodesToDelete, nodesToRestore } from '../../services/nodeDeletion';
import { fetchAllRows } from '../../services/rowTree';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { rowTitle } from './search';

type Deps = {
  api: SyncClient | null;
  tableId: string;
  rows: DataRow[];
  setRows: Dispatch<SetStateAction<DataRow[]>>;
  setTotal: Dispatch<SetStateAction<number>>;
  /** Hardcoded rows (e.g. built-in classes) cannot be deleted from the UI. */
  isLockedRow: (rowId: string) => boolean;
  removeLocalRow: (rowId: string) => void;
  /** Let a restored row be removed again later. */
  forgetRemoved: (rowId: string) => void;
  recordChange: (description: string) => void;
  undoHistory: UndoHistory;
};

/** Nodes about to be deleted: `deleteIds` (roots + what is under them) is null while it is being worked out. */
export type PendingDeletion = { rootIds: string[]; titles: string[]; deleteIds: string[] | null };

type UndoEntry = { ids: string[]; rows: DataRow[]; label: string };

const quote = (title: string) => `"${title}"`;

/** "\"Plan\"", "3 nodes" */
function nodesLabel(titles: string[]): string {
  return titles.length === 1 ? quote(titles[0]) : `${titles.length} nodes`;
}

/**
 * Delete nodes (Delete key / menu) after a confirmation that says exactly what goes; undo with the toast's
 * Undo or Ctrl+Z. Deletion is soft, and parents keep listing the node, so undo puts it back where it was.
 */
export function useNodeDeletion(deps: Deps) {
  const [pending, setPending] = useState<PendingDeletion | null>(null);
  const snapshotRef = useRef<Map<string, DataRow>>(new Map());

  const requestDelete = (rowIds: string[]) => {
    const { api, tableId, rows } = deps;
    const unique = [...new Set(rowIds)].filter(Boolean);
    const locked = unique.filter(deps.isLockedRow);
    if (locked.length > 0) {
      toast.info('Built-in classes come with Structable and cannot be deleted.');
    }
    const rootIds = unique.filter((rowId) => !deps.isLockedRow(rowId));
    if (!api || rootIds.length === 0) return;
    const titleOf = (rowId: string) => {
      const row = rows.find((candidate) => String(candidate['id'] ?? '') === rowId);
      return row ? rowTitle(row) : rowId;
    };
    setPending({ rootIds, titles: rootIds.map(titleOf), deleteIds: null });
    // Children may be on other pages: work it out on the whole table (cached when offline).
    fetchAllRows(api, tableId)
      .catch((err: unknown) => {
        logger.warn({ err }, 'delete: could not load the whole table; using the loaded rows');
        return rows;
      })
      .then((allRows) => {
        snapshotRef.current = new Map(allRows.map((row) => [String(row['id'] ?? ''), row]));
        const deleteIds = nodesToDelete(rootIds, allRows);
        setPending((current) => (current && current.rootIds.join() === rootIds.join() ? { ...current, deleteIds } : current));
      });
  };

  // ── Recycle bin ────────────────────────────────────────────────────────────
  const [bin, setBin] = useState<{ rows: DataRow[] | null; error: string | null } | null>(null);

  const openBin = () => {
    const { api, tableId } = deps;
    if (!api) return;
    setBin({ rows: null, error: null });
    fetchDeletedRows((params) => api.fetchDataRows(tableId, params))
      .then((rows) => setBin((current) => (current ? { rows, error: null } : current)))
      .catch((err: unknown) => {
        logger.warn({ err, tableId }, 'recycle bin: could not load deleted rows');
        setBin((current) => (current ? { rows: [], error: String(err instanceof Error ? err.message : err) } : current));
      });
  };

  /** Restore nodes from the bin, with the deleted nodes under them. */
  const restoreFromBin = (rootIds: string[]) => {
    const deletedRows = bin?.rows ?? [];
    const ids = nodesToRestore(rootIds, deletedRows);
    const byId = new Map(deletedRows.map((row) => [String(row['id'] ?? ''), row]));
    const rows = ids.map((rowId) => byId.get(rowId)).filter((row): row is DataRow => !!row)
      .map((row) => ({ ...row, when_deleted: null }));
    const titles = rootIds.map((rowId) => rowTitle(byId.get(rowId) ?? {}));
    restore({ ids, rows, label: nodesLabel(titles) });
  };

  /** Bring deleted nodes back (`announce`: say so; an undo says it its own way). */
  const restore = (entry: UndoEntry, announce = true) => {
    const { api, tableId } = deps;
    if (!api) return;
    for (const rowId of entry.ids) {
      deps.forgetRemoved(rowId);
      api.restoreRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'restore row failed to queue'));
    }
    deps.setRows((prev) => {
      const present = new Set(prev.map((row) => String(row['id'] ?? '')));
      return [...prev, ...entry.rows.filter((row) => !present.has(String(row['id'] ?? '')))];
    });
    deps.setTotal((total) => total + entry.ids.length);
    deps.recordChange(`Undo delete of ${entry.label}`);
    if (announce) toast.success(`Restored ${entry.label}`);
  };

  /** Delete the nodes (soft: into the recycle bin; their parents keep listing them, so a restore puts them back). */
  const remove = (ids: string[], label: string) => {
    const { api, tableId } = deps;
    if (!api) return;
    for (const rowId of ids) {
      deps.removeLocalRow(rowId);
      api.deleteRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'delete row failed to queue'));
    }
    deps.recordChange(`Delete ${label}`);
  };

  const confirm = () => {
    if (!deps.api || !pending?.deleteIds) return;
    const ids = pending.deleteIds;
    const label = nodesLabel(pending.titles);
    setPending(null);
    remove(ids, label);
    const entry: UndoEntry = { ids, rows: ids.map((rowId) => snapshotRef.current.get(rowId)).filter((row): row is DataRow => !!row), label };
    const step = { label: `Delete ${label}`, undo: () => restore(entry, false), redo: () => remove(ids, label) };
    deps.undoHistory.push(step);
    const below = ids.length - pending.rootIds.length;
    const under = below > 0 ? ` and ${below} ${below === 1 ? 'node' : 'nodes'} under ${pending.rootIds.length === 1 ? 'it' : 'them'}` : '';
    toast(`Deleted ${label}${under}`, {
      duration: 10_000,
      action: {
        label: 'Undo',
        onClick: () => {
          deps.undoHistory.forget(step);
          restore(entry);
        },
      },
    });
  };

  return {
    pending,
    requestDelete,
    confirm,
    cancel: () => setPending(null),
    nodesLabel,
    bin,
    openBin,
    closeBin: () => setBin(null),
    restoreFromBin,
  };
}
