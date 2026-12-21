'use client';

import SyncIndicator from './SyncIndicator';
import type { SyncClient } from '../services/syncClient';
import type { SyncChanges } from '../hooks/useSyncChanges';
import { deletedNodeOf, shownQueuedChange, shownRefusedChange, shownSyncedChange, shownUpload, type ChangeNames } from '../services/pendingChanges';
import type { ClassBadge } from './tree-table/classBadges';
import { showProblem } from './problemToast';

/** How many changes that reached the server the panel lists. */
const SHOWN_SYNCED_CHANGES = 30;

type Props = {
  api: SyncClient | null;
  /** From useSyncChanges (the page also counts them, e.g. to warn before closing). */
  changes: SyncChanges;
  isDownloading: boolean;
  /** The page's table: where nodes of changes that name no table are. */
  tableId: string;
  badgesFor: (classIds: string[]) => ClassBadge[];
  /** How the panel names nodes and columns (plain words, not ids). */
  names: ChangeNames;
};

/** The one sync status of a page (top right), with its panel of pending, refused and synced changes. */
export default function SyncStatus({ api, changes, isDownloading, tableId, badgesFor, names }: Props) {
  const handleRefused = (action: 'retry' | 'discard') => (id: string) => {
    if (!api) return;
    (action === 'retry' ? api.retryRejected(id) : api.discardRejected(id))
      .catch((err: unknown) => showProblem(`Could not ${action} the refused change`, err));
  };
  /** The node back from the recycle bin, then every change refused for its deletion sent again. */
  const handleRestore = (id: string) => {
    const refused = changes.refused.find((change) => change.id === id);
    const node = refused && deletedNodeOf(refused);
    if (!api || !node) return;
    const waiting = changes.refused.filter((change) => {
      const other = deletedNodeOf(change);
      return other?.rowId === node.rowId && other.tableId === node.tableId;
    });
    api.restoreRow(node.tableId, node.rowId)
      .then(() => Promise.all(waiting.map((change) => api.retryRejected(change.id))))
      .catch((err: unknown) => showProblem('Could not restore the node for the refused change', err));
  };
  return (
    <SyncIndicator
      isDownloading={isDownloading}
      tableId={tableId}
      badgesFor={badgesFor}
      pendingChanges={[...changes.queued.map((change) => shownQueuedChange(change, names)), ...changes.uploads.map(shownUpload)]}
      syncedChanges={changes.synced.slice(0, SHOWN_SYNCED_CHANGES).map((change) => shownSyncedChange(change, names))}
      refusedChanges={changes.refused.map((change) => shownRefusedChange(change, names))}
      onRetryRefused={handleRefused('retry')}
      onDiscardRefused={handleRefused('discard')}
      onRestoreRefused={handleRestore}
    />
  );
}
