'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../services/auth';
import { fetchHistory, withNewestPage, withOlderPage, withWaiting, type HistoryEntry, type HistoryScope, type LoadedHistory } from '../services/history';
import { getSyncClient, type SyncClient } from '../services/syncClient';
import logger from '../utils/logger';
import { useOnline } from './useOnline';

/** Changes sent in a burst are read back from the server's history once. */
const REFRESH_DELAY_MS = 400;

const messageOf = (error: unknown) => String(error instanceof Error ? error.message : error);

/**
 * The edits made here that the server does not have yet, always current. Those that have just been sent stay listed
 * until `readBack` has brought them from the server's history, so none vanishes in between.
 */
function useWaitingEdits(scope: HistoryScope, readBack: () => Promise<void>): HistoryEntry[] {
  const session = useSession();
  const userId = session?.user.id;
  const email = session?.user.email;
  const [waiting, setWaiting] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const read = (client: SyncClient) => client.waitingHistory(scope, userId ? { id: userId, email } : null);
    const follow = (client: SyncClient) => {
      let shown = read(client);
      setWaiting(shown);
      const subscription = client.queueLength$.subscribe(() => {
        const now = read(client);
        const ids = new Set(now.map((entry) => entry.id));
        const sent = shown.filter((entry) => !ids.has(entry.id));
        shown = [...now, ...sent];
        setWaiting(shown);
        if (sent.length === 0) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          void readBack().finally(() => {
            if (!current) return;
            shown = read(client);
            setWaiting(shown);
          });
        }, REFRESH_DELAY_MS);
      });
      stop = () => subscription.unsubscribe();
    };
    setWaiting([]);
    getSyncClient()
      .then((client) => { if (current) follow(client); })
      .catch((error: unknown) => logger.error({ error: messageOf(error) }, 'history: could not list the edits waiting here'));
    return () => {
      current = false;
      clearTimeout(timer);
      stop();
    };
  }, [scope, userId, email, readBack]);

  return waiting;
}

export type HistoryView = {
  /** Newest first, with the edits still waiting on this device; null while the first page loads and none waits. */
  entries: HistoryEntry[] | null;
  loaded: LoadedHistory | null;
  error: string | null;
  loadingOlder: boolean;
  loadOlder: () => void;
};

/** The history of `scope` (keep the object stable): the server's, page by page, and this device's waiting edits. */
export function useHistory(scope: HistoryScope): HistoryView {
  const [loaded, setLoaded] = useState<LoadedHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const online = useOnline();
  /** Which scope is shown: an answer for an earlier one is dropped. */
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const readNewest = useCallback(async () => {
    const started = performance.now();
    try {
      const read = await fetchHistory(scope);
      if (scopeRef.current !== scope) return;
      logger.info({ entries: read.page.entries.length, ms: Math.round(performance.now() - started) }, 'history loaded');
      setLoaded((previous) => withNewestPage(previous, read));
      setError(null);
    } catch (err) {
      if (scopeRef.current !== scope) return;
      logger.warn({ err, scope }, 'history: could not load');
      setError(messageOf(err));
    }
  }, [scope]);

  useEffect(() => {
    setLoaded(null);
    setError(null);
  }, [scope]);

  // Read again when the connection is back: what was shown meanwhile may be this device's older copy.
  useEffect(() => { void readNewest(); }, [readNewest, online]);

  const loadOlder = useCallback(() => {
    const before = loaded?.nextBefore;
    if (!before) return;
    setLoadingOlder(true);
    fetchHistory(scope, before)
      .then(({ page }) => {
        if (scopeRef.current === scope) setLoaded((previous) => previous && withOlderPage(previous, page));
      })
      .catch((err: unknown) => {
        logger.warn({ err, scope }, 'history: could not load older edits');
        if (scopeRef.current === scope) setError(messageOf(err));
      })
      .finally(() => setLoadingOlder(false));
  }, [scope, loaded?.nextBefore]);

  const waiting = useWaitingEdits(scope, readNewest);
  const entries = useMemo(
    () => (loaded || waiting.length > 0 ? withWaiting(loaded?.entries ?? [], waiting) : null),
    [loaded, waiting],
  );
  return { entries, loaded, error, loadingOlder, loadOlder };
}
