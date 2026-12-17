'use client';

import { useEffect, useState } from 'react';
import { subscribePendingFiles, type PendingUpload } from '../services/fileStore';
import type { QueuedChange, RejectedChange, SentChange, SyncClient } from '../services/syncClient';

/** Where this device's changes stand: waiting to be sent, files being uploaded, refused, and sent lately. */
export type SyncChanges = { queued: QueuedChange[]; uploads: PendingUpload[]; refused: RejectedChange[]; synced: SentChange[] };

const NONE: SyncChanges = { queued: [], uploads: [], refused: [], synced: [] };

/** The changes themselves, always current (the sync status counts these, so its number and its list are one). */
export function useSyncChanges(client: SyncClient | null): SyncChanges {
  const [changes, setChanges] = useState(NONE);
  useEffect(() => subscribePendingFiles((uploads) => setChanges((prev) => ({ ...prev, uploads }))), []);
  useEffect(() => {
    if (!client) return;
    const queue = client.queueLength$.subscribe(() => setChanges((prev) => ({
      ...prev, queued: client.getQueueSummary(), synced: client.recentlySynced(),
    })));
    const refusals = client.rejected$.subscribe((refused) => setChanges((prev) => ({ ...prev, refused })));
    return () => { queue.unsubscribe(); refusals.unsubscribe(); };
  }, [client]);
  return changes;
}
