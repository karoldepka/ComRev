'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ServerEvent, SyncClient } from '../../services/syncClient';
import type { ApiRemark } from '../../types/table';
import { NODE_REMARK_COLUMN_ID } from '../tree-table/columns';
import { BOARD_ITEM_CLASS_ID } from '../../services/boards';
import { remarkOfEvent } from '../../services/liveExtras';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

/** The comments and notes on whole nodes, by node id (a remark on several nodes is listed under each). */
export type RemarksByNode = ReadonlyMap<string, readonly ApiRemark[]>;

function byNode(remarks: Iterable<ApiRemark>): RemarksByNode {
  const result = new Map<string, ApiRemark[]>();
  for (const remark of remarks) {
    for (const target of remark.targets) {
      if (target.column_id !== NODE_REMARK_COLUMN_ID || !target.row_id) continue;
      result.set(target.row_id, [...(result.get(target.row_id) ?? []), remark]);
    }
  }
  return result;
}

/**
 * The remarks on the board's objects (each object is a node, so they are the same comments and notes the table
 * shows), kept live; and adding a comment, shown at once and queued like any change.
 */
export function useObjectRemarks(api: SyncClient) {
  const [remarks, setRemarks] = useState<ReadonlyMap<string, ApiRemark>>(new Map());

  useEffect(() => {
    let cancelled = false;
    /** `isFirst`: on top of what is known already come those heard of while it was being read. */
    const read = async (isFirst: boolean) => {
      const started = performance.now();
      try {
        const all = await api.fetchRemarks();
        if (cancelled) return;
        setRemarks((heard) => new Map([...all.map((remark) => [remark.id, remark] as const), ...(isFirst ? heard : [])]));
        logger.info({ remarks: all.length, ms: Math.round(performance.now() - started) }, 'board: remarks read');
      } catch (error) {
        logger.warn({ error: String(error) }, 'board: could not read remarks; new ones still show');
      }
    };
    void read(true);
    const missed = api.missed$.subscribe(() => { void read(false); });
    const subscription = api.events$.subscribe((event: ServerEvent) => {
      if (!('remark' in event)) return;
      const { kind, data } = event.remark;
      setRemarks((current) => {
        const next = new Map(current);
        if (kind === 1) next.delete(data.id);
        else next.set(data.id, remarkOfEvent(data));
        return next;
      });
    });
    return () => {
      cancelled = true;
      missed.unsubscribe();
      subscription.unsubscribe();
    };
  }, [api]);

  const addComment = useCallback((nodeId: string, body: string) => {
    const remark: ApiRemark = {
      id: newId(), body, kind: 'comment', is_private: false, user_ids_can_read: [], resolved_at: null,
      targets: [{ row_id: nodeId, column_id: NODE_REMARK_COLUMN_ID }],
    };
    setRemarks((current) => new Map(current).set(remark.id, remark));
    api.upsertRemark(remark.id, remark.kind, body, remark.targets.map((target) => ({ ...target, table_id: BOARD_ITEM_CLASS_ID })))
      .catch((error: unknown) => {
        logger.error({ error: String(error), nodeId }, 'board: could not queue a comment');
        showProblem('Could not save the comment', error);
      });
  }, [api]);

  const remarksByNode = useMemo(() => byNode(remarks.values()), [remarks]);

  return { remarksByNode, addComment };
}
