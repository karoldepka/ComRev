'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { pairwise } from 'rxjs';
import { withDirectGrant, type GivenAccess, type NodeSharing } from '../services/sharing';
import type { SyncClient } from '../services/syncClient';
import logger from '../utils/logger';

export type NodeSharingState = {
  /** null while loading (or for several nodes, which have no single answer). */
  sharing: NodeSharing | null;
  /** Why nothing could be read (offline with no copy, server refused, …). */
  loadError: string | null;
  /** Show a change at once (it is queued separately); null: the access is taken away. */
  applyLocally: (principal: string, given: GivenAccess | null) => void;
};

/**
 * Who has access to one node, offline-first: the server's answer or its offline copy, with this device's
 * queued changes on top. Reloaded when someone changes this node's access and when the queue has synced
 * (so the server's version — e.g. people's emails — replaces the local guess).
 */
export function useNodeSharing(api: SyncClient, tableId: string, rowId: string | null): NodeSharingState {
  const [sharing, setSharing] = useState<NodeSharing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Only the latest read may land (an older, slower answer must not overwrite a newer one). */
  const readCount = useRef(0);

  const reload = useCallback(() => {
    if (!rowId) return;
    const read = ++readCount.current;
    api.fetchNodeSharing(tableId, rowId)
      .then((next) => {
        if (read !== readCount.current) return;
        setSharing(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        logger.warn({ error: String(error), tableId, rowId }, 'share: could not read who has access');
        if (read === readCount.current) setLoadError(error instanceof Error ? error.message : String(error));
      });
  }, [api, tableId, rowId]);

  useEffect(() => {
    reload();
    const events = api.events$.subscribe((event) => {
      if ('node_grant' in event && event.node_grant.table_id === tableId && event.node_grant.row_id === rowId) reload();
    });
    const missed = api.missed$.subscribe(reload);
    const synced = api.queueLength$.pipe(pairwise()).subscribe(([before, now]) => {
      if (before > 0 && now === 0) reload();
    });
    return () => {
      readCount.current++; // answers still on their way are for a closed dialog
      events.unsubscribe();
      missed.unsubscribe();
      synced.unsubscribe();
    };
  }, [api, tableId, rowId, reload]);

  const applyLocally = useCallback((principal: string, given: GivenAccess | null) => {
    if (!rowId) return;
    setSharing((prev) => prev && { ...prev, grants: withDirectGrant(prev.grants, tableId, rowId, principal, given) });
  }, [tableId, rowId]);

  return { sharing, loadError, applyLocally };
}
