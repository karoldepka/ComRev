'use client';

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { showLoadProblem } from '../components/problemToast';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import type { ApiTable } from '../types/table';
import logger from '../utils/logger';

const RETRY_MS = 3_000;

/**
 * Every table (view) in the list of whoever uses the app: this tab's copy at once (browser Back), else this device's
 * while the server answers; a failed read is tried again until it works. The third: whether the list is known (what is
 * missing from it is not theirs, or was opened by a link).
 */
export function useTables(): [ApiTable[], Dispatch<SetStateAction<ApiTable[]>>, boolean] {
  const [tables, setTables] = useState<ApiTable[]>(() => peekSyncClient()?.peekTables() ?? []);
  const [isKnown, setIsKnown] = useState(() => peekSyncClient()?.peekTables() !== undefined);

  useEffect(() => {
    let active = true;
    let liveShown = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    getSyncClient()
      .then((client) => client.cachedTables())
      .then((cached) => { if (active && cached && !liveShown) setTables(cached); })
      .catch((error: unknown) => logger.warn({ error: String(error) }, 'could not read the offline copy of the tables'))
      .finally(() => { if (active) setIsKnown(true); });
    const load = () => {
      getSyncClient()
        .then((client) => client.fetchTables())
        .then((live) => { if (active) { liveShown = true; setTables(live); } })
        .catch((error: unknown) => {
          if (!active) return;
          showLoadProblem('Could not load the list of tables', error, 'fetch-tables-error');
          retryTimer = setTimeout(load, RETRY_MS);
        });
    };
    load();
    // Someone shared a table with them, or stopped sharing it.
    const access = getSyncClient().then((client) => client.accessChanged$.subscribe(load));
    return () => {
      active = false;
      clearTimeout(retryTimer);
      access.then((subscription) => subscription.unsubscribe()).catch(() => { /* the client did not start: nothing to end */ });
    };
  }, []);

  return [tables, setTables, isKnown];
}
