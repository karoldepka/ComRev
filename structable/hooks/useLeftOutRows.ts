'use client';

import { useEffect, useRef, useState } from 'react';
import { findLeftOutRows, type AskRows, type LeftOutAnswer } from '../services/leftOutRows';
import type { Filters } from '../utils/columnFilters';
import logger from '../utils/logger';

/** Changed filters have their rows read first (the table is `loading` right after the change): not asked before. */
const ASK_AFTER_MS = 50;

type Told = LeftOutAnswer & { viewKey: string };

/**
 * What `filters` leave out of the view `viewKey`: null without filters, or not known yet. Asked again when the filters,
 * or how many rows they keep (`total`), change, and after every load; the answer before stays until then, so that the
 * line under the rows never flickers.
 */
export function useLeftOutRows({ viewKey, filters, total, linkedRowId, loading, showingCopy, ask }: {
  viewKey: string;
  filters: Filters;
  total: number;
  /** The row the address points to, while it is not among the rows shown. */
  linkedRowId: string | null;
  loading: boolean;
  /** While loading: whether the rows on screen are this device's copy of what is loaded. */
  showingCopy: boolean;
  ask: AskRows | null;
}): LeftOutAnswer | null {
  const [told, setTold] = useState<Told | null>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const isFiltered = Object.keys(filters).length > 0;
  const canAsk = ask !== null && isFiltered && (!loading || showingCopy);

  useEffect(() => {
    if (!canAsk) return;
    let cancelled = false;
    const show = (leftOut: LeftOutAnswer['leftOut']) => {
      const now: Told = { viewKey, leftOut, filters, keptCount: total };
      if (!cancelled) setTold((before) => (JSON.stringify(before) === JSON.stringify(now) ? before : now));
    };
    const timer = setTimeout(() => {
      if (!askRef.current) return;
      findLeftOutRows(askRef.current, filters, linkedRowId).then(show, (error: unknown) => {
        logger.warn({ error: String(error), viewKey }, 'could not tell how many rows the filters leave out');
        show('unknown');
      });
    }, ASK_AFTER_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [viewKey, canAsk, loading, filters, total, linkedRowId]);

  return isFiltered && told?.viewKey === viewKey ? told : null;
}
