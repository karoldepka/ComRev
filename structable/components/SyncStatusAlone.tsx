'use client';

import { useSyncClient } from '../hooks/useSyncClient';
import type { ChangeNames } from '../services/pendingChanges';
import type { ClassBadge } from './tree-table/classBadges';
import SyncStatus from './SyncStatus';

const noBadges = (): ClassBadge[] => [];

/**
 * The sync status of a page that shows no table or board (one closed to the reader, or deleted): changes of theirs
 * that the server refused are here to copy or discard. Nothing on the page names their nodes, so only tables are named.
 */
export default function SyncStatusAlone({ tableId }: { tableId: string }) {
  const api = useSyncClient();
  const names: ChangeNames = { node: () => undefined, columnLabel: () => undefined, tableTitle: (id) => api?.tableTitle(id) };
  return <SyncStatus api={api} isDownloading={false} tableId={tableId} badgesFor={noBadges} names={names} />;
}
