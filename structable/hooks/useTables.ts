'use client';

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { showLoadProblem } from '../components/problemToast';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import { tablesAfter } from '../services/tableList';
import { whenSeen } from '../services/whenSeen';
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
    const live = getSyncClient().then((client) => {
      // Tables made, deleted or shared with them (or no longer).
      const subscription = client.accessChanged$.pipe(whenSeen()).subscribe(load);
      // Renamed or set up, in whichever tab or on whichever device.
      subscription.add(client.events$.subscribe((event) => setTables((prev) => tablesAfter(prev, event))));
      return subscription;
    });
    return () => {
      active = false;
      clearTimeout(retryTimer);
      live.then((subscription) => subscription.unsubscribe()).catch(() => { /* the client did not start: nothing to end */ });
    };
  }, []);

  return [tables, setTables, isKnown];
}
