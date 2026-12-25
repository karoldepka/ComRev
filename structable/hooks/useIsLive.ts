'use client';

import { useEffect, useState } from 'react';
import type { SyncClient } from '../services/syncClient';

/** Whether the server can be heard (true until it was silent for a while). */
export function useIsLive(client: SyncClient | null): boolean {
  const [isLive, setIsLive] = useState(true);
  useEffect(() => {
    const subscription = client?.isLive$.subscribe(setIsLive);
    return () => subscription?.unsubscribe();
  }, [client]);
  return isLive;
}
