import { useEffect, useState } from 'react';
import { showProblem } from '../components/problemToast';
import { getSyncClient, peekSyncClient, type SyncClient } from '../services/syncClient';

/** The page's sync client: at once when it is there already, else as soon as it is loaded (null until then). */
export function useSyncClient(): SyncClient | null {
  const [api, setApi] = useState<SyncClient | null>(() => peekSyncClient() ?? null);
  useEffect(() => {
    if (api) return;
    getSyncClient().then(setApi).catch((error: unknown) => showProblem('Could not start syncing', error));
  }, [api]);
  return api;
}
