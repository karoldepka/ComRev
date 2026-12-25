'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../services/auth';
import {
  fetchHistory, firstPage, HistoryRefused, withNewestPage, withOlderPage, withWaiting,
  type HistoryEntry, type HistoryPage, type HistoryReader, type HistoryScope, type LoadedHistory,
} from '../services/history';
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
function useWaitingEdits(scope: HistoryScope, reader: HistoryReader, readBack: () => Promise<void>): HistoryEntry[] {
  const [waiting, setWaiting] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const read = (client: SyncClient) => client.waitingHistory(scope, reader);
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
  }, [scope, reader, readBack]);

  return waiting;
}

/** The signed-in user, the same object until it is someone else. */
export function useHistoryReader(): HistoryReader {
  const user = useSession()?.user;
  const id = user?.id;
  const email = user?.email;
  return useMemo(() => (id ? { id, email } : null), [id, email]);
}

async function keepOnDevice(page: HistoryPage): Promise<void> {
  const started = performance.now();
  try {
    await (await getSyncClient()).keepHistory(page);
    logger.debug({ entries: page.entries.length, ms: Math.round(performance.now() - started) }, 'history kept on this device');
  } catch (error) {
    logger.error({ error: messageOf(error) }, 'history: could not keep it on this device');
  }
}

/** Why what is shown is not the server's latest: it can't be reached (offline is normal), or it answered otherwise. */
export type HistoryProblem = { unreachable: boolean; message: string };

const problemOf = (error: unknown): HistoryProblem => ({ unreachable: !(error instanceof HistoryRefused), message: messageOf(error) });

export type HistoryView = {
  /** Newest first, with the edits still waiting on this device; null while nothing is known yet. */
  entries: HistoryEntry[] | null;
  loaded: LoadedHistory | null;
  problem: HistoryProblem | null;
  loadingOlder: boolean;
  loadOlder: () => void;
};

/**
 * The history of `scope` (keep the object stable), with this device's waiting edits: at once what the device has kept,
 * then the server's, page by page. Every page the server tells is kept for the next time.
 */
export function useHistory(scope: HistoryScope): HistoryView {
  const reader = useHistoryReader();
  const [loaded, setLoaded] = useState<LoadedHistory | null>(null);
  const [problem, setProblem] = useState<HistoryProblem | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const online = useOnline();

  /** Which history is shown: an answer for an earlier one is dropped. */
  const shown = useMemo(() => ({ scope, reader }), [scope, reader]);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const readKept = useCallback(async (before?: string): Promise<HistoryPage> => {
    const started = performance.now();
    const page = await (await getSyncClient()).keptHistory(shown.scope, shown.reader, before);
    logger.info({ entries: page.entries.length, ms: Math.round(performance.now() - started) }, 'history read from this device');
    return page;
  }, [shown]);

  const readNewest = useCallback(async () => {
    const started = performance.now();
    try {
      const page = await fetchHistory(shown.scope);
      void keepOnDevice(page);
      if (shownRef.current !== shown) return;
      logger.info({ entries: page.entries.length, ms: Math.round(performance.now() - started) }, 'history loaded');
      setLoaded((previous) => withNewestPage(previous, page));
      setProblem(null);
    } catch (error) {
      if (shownRef.current !== shown) return;
      logger.warn({ error: messageOf(error), scope: shown.scope }, 'history: the server did not tell it');
      setProblem(problemOf(error));
    }
  }, [shown]);

  useEffect(() => {
    setLoaded(null);
    setProblem(null);
    readKept()
      .then((page) => {
        // The server may have been faster.
        if (shownRef.current === shown) setLoaded((server) => server ?? firstPage(page, true));
      })
      .catch((error: unknown) => logger.error({ error: messageOf(error) }, 'history: could not read what this device kept'));
  }, [shown, readKept]);

  // Read again when the connection is back: changes made elsewhere meanwhile are missing.
  useEffect(() => { void readNewest(); }, [readNewest, online]);

  const loadOlder = useCallback(() => {
    const before = loaded?.nextBefore;
    if (!before) return;
    const add = (page: HistoryPage, fromDevice: boolean) => {
      if (shownRef.current === shown) setLoaded((previous) => previous && withOlderPage(previous, page, fromDevice));
    };
    const fromServer = async () => {
      const page = await fetchHistory(shown.scope, before);
      void keepOnDevice(page);
      add(page, false);
    };
    setLoadingOlder(true);
    fromServer()
      .catch(async (error: unknown) => {
        logger.warn({ error: messageOf(error), scope: shown.scope }, 'history: older edits not from the server; reading what this device kept');
        if (shownRef.current === shown) setProblem(problemOf(error));
        add(await readKept(before), true);
      })
      .catch((error: unknown) => logger.error({ error: messageOf(error) }, 'history: could not load older edits'))
      .finally(() => setLoadingOlder(false));
  }, [shown, loaded?.nextBefore, readKept]);

  const waiting = useWaitingEdits(scope, reader, readNewest);
  const entries = useMemo(
    () => (loaded || waiting.length > 0 ? withWaiting(loaded?.entries ?? [], waiting) : null),
    [loaded, waiting],
  );
  return { entries, loaded, problem, loadingOlder, loadOlder };
}
