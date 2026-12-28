'use client';

import { useEffect } from 'react';
import SyncIndicator from './SyncIndicator';
import type { SyncClient } from '../services/syncClient';
import { useOnline } from '../hooks/useOnline';
import { useIsBehind, useIsLive } from '../hooks/useIsLive';
import { useSyncChanges } from '../hooks/useSyncChanges';
import { useUnloadWarning } from '../hooks/useUnloadWarning';
import { deletedNodeOf, shownQueuedChange, shownRefusedChange, shownSyncedChange, shownUpload, type ChangeNames } from '../services/pendingChanges';
import type { ClassBadge } from './tree-table/classBadges';
import { clearStorageFault, showProblem, showStorageFault } from './problemToast';

/** How many changes that reached the server the panel lists, and of those waiting the first how many. */
const SHOWN_SYNCED_CHANGES = 30;
const SHOWN_PENDING_CHANGES = 200;

type Props = {
  api: SyncClient | null;
  /** Something typed is not even a change yet (an open editor): closing the page asks first. */
  hasUnsavedInput?: boolean;
  isDownloading: boolean;
  /** The page's table: where nodes of changes that name no table are. */
  tableId: string;
  badgesFor: (classIds: string[]) => ClassBadge[];
  /** How the panel names nodes and columns (plain words, not ids). */
  names: ChangeNames;
};

/** A change that is only in this tab gets a message when it stays so: usually the server has it a moment later. */
const STORAGE_FAULT_AFTER_MS = 3_000;

/**
 * The one sync status of a page (top right), with its panel of pending, refused and synced changes. It follows the
 * queue by itself, so the page around it is not rendered again for every change sent. While a change is not on the
 * server yet (kept on this device, but only sent while a tab is open), closing the page asks first.
 */
export default function SyncStatus({ api, hasUnsavedInput = false, isDownloading, tableId, badgesFor, names }: Props) {
  const changes = useSyncChanges(api);
  const isOnline = useOnline();
  const isLive = useIsLive(api);
  const isBehind = useIsBehind(api);
  const pendingCount = changes.queued.length + changes.uploads.length;
  const onlyHereCount = [...changes.queued, ...changes.refused].filter((change) => change.only_here).length;
  useUnloadWarning(hasUnsavedInput || pendingCount > 0 || onlyHereCount > 0);
  const fault = onlyHereCount > 0 ? changes.storageFault : null;
  useEffect(() => {
    if (!fault) return;
    const timer = window.setTimeout(() => showStorageFault(fault), STORAGE_FAULT_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      clearStorageFault();
    };
  }, [fault]);
  const listChanges = () => ({
    pending: [...changes.queued.slice(0, SHOWN_PENDING_CHANGES).map((change) => shownQueuedChange(change, names)), ...changes.uploads.map(shownUpload)],
    synced: (api?.recentlySynced(SHOWN_SYNCED_CHANGES) ?? []).map((change) => shownSyncedChange(change, names)),
    refused: changes.refused.map((change) => shownRefusedChange(change, names)),
  });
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
      connection={!isOnline ? 'offline' : isLive ? 'live' : 'silent'}
      isDownloading={isDownloading || isBehind}
      tableId={tableId}
      badgesFor={badgesFor}
      pendingCount={pendingCount}
      refusedCount={changes.refused.length}
      onlyHereCount={onlyHereCount}
      storageFault={changes.storageFault}
      listChanges={listChanges}
      onRetryRefused={handleRefused('retry')}
      onDiscardRefused={handleRefused('discard')}
      onRestoreRefused={handleRestore}
    />
  );
}
