'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DataRow } from '../../types/table';
import { childIdsOf } from '../../services/rowTree';
import { nodesToRestore } from '../../services/nodeDeletion';
import { rowTitle } from './search';
import ClassBadgeIcon from './ClassBadgeIcon';
import type { ClassBadge } from './classBadges';

type Props = {
  /** Deleted rows of the table, newest deletion first; null while loading. */
  deletedRows: DataRow[] | null;
  error: string | null;
  onRestore: (rowIds: string[]) => void;
  /** A node's class icons (shown before its name, as wherever an item is named). */
  badgesOf: (row: DataRow) => ClassBadge[];
  onClose: () => void;
};

const idOf = (row: DataRow) => String(row['id'] ?? '');

function deletedAgo(row: DataRow): string {
  const at = Date.parse(String(row['when_deleted'] ?? ''));
  if (Number.isNaN(at)) return '';
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(at).toLocaleDateString();
}

/**
 * The table's recycle bin: deleted nodes (top of each deleted subtree), newest first. Restoring a node brings
 * back the deleted nodes under it too, in their places.
 */
export default function RecycleBinDialog({ deletedRows, error, onRestore, badgesOf, onClose }: Props) {
  const [checked, setChecked] = useState<Set<string>>(new Set());

  // Show each deleted subtree once, by its top node; nodes under it come back with it.
  const tops = useMemo(() => {
    if (!deletedRows) return null;
    const underDeleted = new Set(deletedRows.flatMap(childIdsOf));
    return deletedRows.filter((row) => !underDeleted.has(idOf(row)));
  }, [deletedRows]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const toggle = (rowId: string) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(rowId)) next.delete(rowId);
    else next.add(rowId);
    return next;
  });
  const restore = (rowIds: string[]) => { onRestore(rowIds); onClose(); };

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog recycle-bin-dialog" role="dialog" aria-modal="true" aria-label="Recycle bin" onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Recycle bin</h2>
        <p className="dialog-context">Deleted nodes of this table. Restoring a node brings back what was under it, in its place.</p>
        {error && <p className="dialog-error">Could not load the recycle bin: {error}</p>}
        {!tops && !error && <p className="dialog-context">Loading…</p>}
        {tops && tops.length === 0 && <p className="dialog-body">The recycle bin is empty.</p>}
        {tops && tops.length > 0 && (
          <ul className="recycle-bin-list">
            {tops.map((row) => {
              const rowId = idOf(row);
              const under = nodesToRestore([rowId], deletedRows ?? []).length - 1;
              return (
                <li key={rowId}>
                  <label className="recycle-bin-item">
                    <input type="checkbox" checked={checked.has(rowId)} onChange={() => toggle(rowId)} />
                    <span className="recycle-bin-title">
                      {badgesOf(row).slice(0, 2).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
                      <span className="item-link-title">{rowTitle(row) || 'Untitled'}</span>
                    </span>
                    {under > 0 && <span className="recycle-bin-meta">+{under} under it</span>}
                    <span className="recycle-bin-meta">{deletedAgo(row)}</span>
                  </label>
                  <button type="button" className="dialog-btn-secondary recycle-bin-restore" onClick={() => restore([rowId])}>
                    Restore
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Close</button>
          <button type="button" className="dialog-btn-primary" disabled={checked.size === 0} onClick={() => restore([...checked])}>
            Restore {checked.size > 0 ? checked.size : ''} selected
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
