'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { localStore, type StoredRunningTimer } from '../../services/localStore';
import type { SyncClient } from '../../services/syncClient';
import {
  endPeriod,
  fetchTimePeriods,
  formatDuration,
  periodSeconds,
  secondsByNode,
  startPeriod,
  type TimePeriod,
} from '../../services/timeTracking';
import logger from '../../utils/logger';

export type RunningTimer = StoredRunningTimer;

/**
 * Time tracking for the nodes of one table: the periods tracked on them, and the device's running timer
 * (one at a time, possibly on another table). Starting a timer ends the running one.
 */
export function useTimeTracking(api: SyncClient | null, tableId: string, titleOf: (nodeId: string) => string) {
  const [periods, setPeriods] = useState<TimePeriod[]>([]);
  const [running, setRunningState] = useState<RunningTimer | null>(() => localStore.getRunningTimer());

  const setRunning = useCallback((timer: RunningTimer | null) => {
    setRunningState(timer);
    localStore.setRunningTimer(timer);
  }, []);

  useEffect(() => {
    if (!api) return;
    let active = true;
    setPeriods([]);
    fetchTimePeriods(api, tableId)
      .then((loaded) => { if (active) setPeriods(loaded); })
      .catch((err: unknown) => logger.warn({ err, tableId }, 'time tracking: could not load periods'));
    return () => { active = false; };
  }, [api, tableId]);

  // A timer started on another device shows here too.
  useEffect(() => {
    if (running) return;
    const open = periods.find((period) => !period.ended);
    if (open) setRunning({ period: open, nodeTitle: titleOf(open.nodeId) });
  }, [periods]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = useCallback(() => {
    if (!api || !running) return;
    const ended = endPeriod(api, running.period);
    setPeriods((prev) => prev.map((period) => (period.id === ended.id ? ended : period)));
    setRunning(null);
  }, [api, running, setRunning]);

  const isRunning = (nodeId: string) => running?.period.nodeId === nodeId && running.period.nodeTableId === tableId;

  const start = (nodeId: string) => {
    if (!api) return;
    if (running) stop();
    const period = startPeriod(api, tableId, nodeId, titleOf(nodeId));
    setPeriods((prev) => [...prev, period]);
    setRunning({ period, nodeTitle: titleOf(nodeId) });
  };

  const toggle = (nodeId: string) => (isRunning(nodeId) ? stop() : start(nodeId));

  /** Finished periods' totals, computed once per change; the running period is added live. */
  const finishedSeconds = useMemo(() => secondsByNode(periods.filter((period) => period.ended), 0), [periods]);

  /** Seconds tracked on a node so far (the running period counts up to now). */
  const trackedSeconds = (nodeId: string) => {
    const finished = finishedSeconds.get(nodeId) ?? 0;
    return isRunning(nodeId) && running ? finished + periodSeconds(running.period, Date.now()) : finished;
  };

  /** Menu label for starting/stopping the timer on a node. */
  const menuLabel = (nodeId: string) => {
    const tracked = trackedSeconds(nodeId);
    if (isRunning(nodeId)) return `Stop timer (${formatDuration(tracked)} tracked)`;
    return tracked > 0 ? `Start timer (${formatDuration(tracked)} tracked)` : 'Start timer';
  };

  return { running, isRunning, start, stop, toggle, trackedSeconds, menuLabel };
}
