'use client';

import { useEffect, useState } from 'react';
import type { Observable } from 'rxjs';
import type { SyncClient } from '../services/syncClient';

function useLatest<T>(values$: Observable<T> | undefined, before: T): T {
  const [latest, setLatest] = useState(before);
  useEffect(() => {
    const subscription = values$?.subscribe(setLatest);
    return () => subscription?.unsubscribe();
  }, [values$]);
  return latest;
}

/** Whether the server can be heard (true until it was silent for a while). */
export const useIsLive = (client: SyncClient | null): boolean => useLatest(client?.isLive$, true);

/** Whether something shown may be an old copy only because the server did not answer when it was read. */
export const useIsBehind = (client: SyncClient | null): boolean => useLatest(client?.isBehind$, false);
