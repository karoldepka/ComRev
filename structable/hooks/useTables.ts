'use client';

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { showLoadProblem } from '../components/problemToast';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import type { ApiTable } from '../types/table';
import logger from '../utils/logger';

const RETRY_MS = 3_000;

/**
 * Every table (view) of the app: this tab's copy at once (browser Back), else this device's while the server
 * answers; a failed read is tried again until it works.
 */
export function useTables(): [ApiTable[], Dispatch<SetStateAction<ApiTable[]>>] {
  const [tables, setTables] = useState<ApiTable[]>(() => peekSyncClient()?.peekTables() ?? []);

  useEffect(() => {
    let active = true;
    let liveShown = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    getSyncClient()
      .then((client) => client.cachedTables())
      .then((cached) => { if (active && cached && !liveShown) setTables(cached); })
      .catch((error: unknown) => logger.warn({ error: String(error) }, 'could not read the offline copy of the tables'));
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
    return () => { active = false; clearTimeout(retryTimer); };
  }, []);

  return [tables, setTables];
}
