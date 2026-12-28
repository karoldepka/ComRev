'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { showLoadProblem } from '../components/problemToast';
import { showAddress } from '../services/links';
import { TABLES_TABLE_ID } from '../services/nodeScope';
import type { OpenedTable } from '../services/openedTable';
import { getSyncClient } from '../services/syncClient';
import { tablesAfter } from '../services/tableList';
import type { ApiTable } from '../types/table';
import logger from '../utils/logger';
import { useTables } from './useTables';

const RETRY_MS = 3_000;
/** A tab looked at again asks whether what it opened by a link is still open, but not all the time. */
const ASK_AGAIN_MS = 60_000;

/** 'closed': there is no such table, or it is not shared with whoever uses the app. */
export type TableState = 'open' | 'closed' | 'deleted';

export type TableHere = {
  /** Every table of the list, and the one at this address when it is not in it. */
  tables: ApiTable[];
  changeTables: (change: (tables: ApiTable[]) => ApiTable[]) => void;
  table: ApiTable | undefined;
  /** 'open' also while it is not known yet: its rows show as soon as they are there. */
  state: TableState;
  /** Closed now, but it was open on this page before. */
  wasOpen: boolean;
  /** Asks the server again (e.g. after a deleted table was restored). */
  recheck: () => void;
};

type Answer = { tableId: string; table: OpenedTable | null };

/** The answer with its table changed as one of a list. */
function changedAnswer(answer: Answer | null, change: (tables: ApiTable[]) => ApiTable[]): Answer | null {
  const [before, after] = [answer?.table, answer?.table && change([answer.table]).find((table) => table.id === answer.tableId)];
  return answer && before && after && after !== before ? { ...answer, table: { ...before, ...after } } : answer;
}

/** The table at this address: from the reader's list, else asked for by its id (a public link, a class without a table). */
export function useTableHere(tableId: string): TableHere {
  const [listed, setListed, isListKnown] = useTables();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [checks, setChecks] = useState(0);
  const recheck = useCallback(() => setChecks((count) => count + 1), []);
  const listedTable = listed.find((table) => table.id === tableId);
  const isAsked = isListKnown && !listedTable && tableId !== TABLES_TABLE_ID;

  useEffect(() => {
    if (!isAsked) return;
    let isActive = true;
    let isLive = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let askedAt = 0;
    const load = () => {
      askedAt = Date.now();
      getSyncClient()
        .then((client) => {
          showAddress(tableId, window.location);
          return client.fetchTable(tableId);
        })
        .then((table) => { if (isActive) { isLive = true; setAnswer({ tableId, table }); } })
        .catch((error: unknown) => {
          if (!isActive) return;
          showLoadProblem('Could not open the table', error, 'fetch-table-error');
          retryTimer = setTimeout(load, RETRY_MS);
        });
    };
    getSyncClient()
      .then((client) => client.cachedTable(tableId))
      .then((table) => { if (isActive && !isLive && table) setAnswer({ tableId, table }); })
      .catch((error: unknown) => logger.warn({ error: String(error), tableId }, 'could not read the offline copy of the table'));
    load();
    // The stream may be down for long without the page noticing (a sleeping device).
    const onLook = () => { if (document.visibilityState === 'visible' && Date.now() - askedAt > ASK_AGAIN_MS) load(); };
    document.addEventListener('visibilitychange', onLook);
    const live = getSyncClient().then((client) => {
      const subscription = client.accessChanged$.subscribe(load);
      subscription.add(client.events$.subscribe((event) => setAnswer((prev) => changedAnswer(prev, (tables) => tablesAfter(tables, event)))));
      return subscription;
    });
    return () => {
      isActive = false;
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onLook);
      live.then((subscription) => subscription.unsubscribe()).catch(() => { /* the client did not start: nothing to end */ });
    };
  }, [isAsked, tableId, checks]);

  const opened = isAsked && answer?.tableId === tableId ? answer.table : undefined;
  const tables = useMemo(() => (opened ? [...listed, opened] : listed), [listed, opened]);
  const changeTables = useCallback((change: (tables: ApiTable[]) => ApiTable[]) => {
    setListed(change);
    setAnswer((prev) => changedAnswer(prev, change));
  }, [setListed]);
  const state = opened === null ? 'closed' : opened?.when_deleted ? 'deleted' : 'open';
  const table = listedTable ?? opened ?? undefined;
  const [openedId, setOpenedId] = useState<string | null>(null);
  if (table && openedId !== tableId) setOpenedId(tableId);
  return { tables, changeTables, table, state, wasOpen: state === 'closed' && openedId === tableId, recheck };
}
