import { newId } from '../utils/ids';
import type { SyncClient } from './syncClient';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';

/**
 * Time tracking on nodes. Each tracked period is an object of its own: a row of the `time_periods` table
 * (so it syncs, repairs across stores and can be viewed/corrected like any table) pointing at the node.
 * A running period has no end yet. At most one period runs at a time (starting another ends it).
 */
export const TIME_PERIODS_TABLE_ID = 'time_periods';

export const TIME_PERIOD_FIELDS = {
  nodeTableId: 'node_table_id',
  nodeId: 'node_id',
  started: 'when_started',
  ended: 'when_ended',
} as const;

export type TimePeriod = {
  id: string;
  nodeTableId: string;
  nodeId: string;
  /** ISO timestamps; `ended` is null while the timer runs. */
  started: string;
  ended: string | null;
};

const PAGE_SIZE = 200; // server maximum per page
const RETRY_MAX_DELAY_MS = 30_000;

/** Keep trying a write until it succeeds (data must not be lost on a flaky connection); logs every failure. */
async function retryUntilDone(what: string, write: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await write();
      return;
    } catch (err) {
      const delay = Math.min(1000 * 2 ** attempt, RETRY_MAX_DELAY_MS);
      logger.warn({ err, attempt, delay }, `time tracking: ${what} failed; retrying`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

let tableReady: Promise<void> | null = null;

/** Register the periods table and its typed columns (idempotent; once per page load). */
function ensureTimePeriodsTable(api: SyncClient): Promise<void> {
  tableReady ??= retryUntilDone('creating the time periods table', async () => {
    await api.createTable({ id: TIME_PERIODS_TABLE_ID, title: 'Time Periods', tagline: 'Time tracked on nodes' });
    const columns: { id: string; title: string; types: string[]; after: string }[] = [
      { id: TIME_PERIOD_FIELDS.started, title: 'Started', types: ['timestamptz'], after: 'full_name' },
      { id: TIME_PERIOD_FIELDS.ended, title: 'Ended', types: ['timestamptz'], after: TIME_PERIOD_FIELDS.started },
      { id: TIME_PERIOD_FIELDS.nodeId, title: 'Node', types: ['text'], after: TIME_PERIOD_FIELDS.ended },
      { id: TIME_PERIOD_FIELDS.nodeTableId, title: 'Node table', types: ['text'], after: TIME_PERIOD_FIELDS.nodeId },
    ];
    for (const column of columns) {
      await api.createCustomColumn(TIME_PERIODS_TABLE_ID, {
        title: column.title,
        types: column.types,
        position_after: column.after,
      }, column.id);
    }
  });
  return tableReady;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

export function periodFromRow(row: DataRow): TimePeriod | null {
  const id = text(row['id']);
  const nodeTableId = text(row[TIME_PERIOD_FIELDS.nodeTableId]);
  const nodeId = text(row[TIME_PERIOD_FIELDS.nodeId]);
  const started = text(row[TIME_PERIOD_FIELDS.started]);
  if (!id || !nodeTableId || !nodeId || !started) return null;
  return { id, nodeTableId, nodeId, started, ended: text(row[TIME_PERIOD_FIELDS.ended]) };
}

/** Every period tracked on nodes of `nodeTableId` (all pages). */
export async function fetchTimePeriods(api: SyncClient, nodeTableId: string): Promise<TimePeriod[]> {
  const periods: TimePeriod[] = [];
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({
      page: String(page),
      per_page: String(PAGE_SIZE),
      sort: `${TIME_PERIOD_FIELDS.started}:asc`,
      [TIME_PERIOD_FIELDS.nodeTableId]: nodeTableId,
    });
    const payload = await api.fetchDataRows(TIME_PERIODS_TABLE_ID, params);
    periods.push(...payload.data.map(periodFromRow).filter((period): period is TimePeriod => !!period));
    if (payload.data.length === 0 || page * PAGE_SIZE >= payload.total) return periods;
  }
}

/** Start a period on a node now; it is saved in the background (retried until it is). */
export function startPeriod(api: SyncClient, nodeTableId: string, nodeId: string, nodeTitle: string): TimePeriod {
  const period: TimePeriod = { id: newId(), nodeTableId, nodeId, started: new Date().toISOString(), ended: null };
  void ensureTimePeriodsTable(api).then(() => retryUntilDone('saving a started period', () => api.createRow(TIME_PERIODS_TABLE_ID, period.id, {
    full_name: nodeTitle,
    [TIME_PERIOD_FIELDS.nodeTableId]: nodeTableId,
    [TIME_PERIOD_FIELDS.nodeId]: nodeId,
    [TIME_PERIOD_FIELDS.started]: period.started,
  })));
  return period;
}

/** End a running period now; saved in the background (retried until it is). */
export function endPeriod(api: SyncClient, period: TimePeriod): TimePeriod {
  const ended: TimePeriod = { ...period, ended: new Date().toISOString() };
  void ensureTimePeriodsTable(api).then(() => retryUntilDone('saving an ended period', () =>
    api.upsertCellValue(period.id, TIME_PERIOD_FIELDS.ended, ended.ended, TIME_PERIODS_TABLE_ID)));
  return ended;
}

export function periodSeconds(period: TimePeriod, nowMs: number): number {
  const end = period.ended ? Date.parse(period.ended) : nowMs;
  return Math.max(0, (end - Date.parse(period.started)) / 1000);
}

/** Seconds tracked per node id (a running period counts up to `nowMs`). */
export function secondsByNode(periods: TimePeriod[], nowMs: number): Map<string, number> {
  const totals = new Map<string, number>();
  for (const period of periods) totals.set(period.nodeId, (totals.get(period.nodeId) ?? 0) + periodSeconds(period, nowMs));
  return totals;
}

/** "1h 05m", "12m 03s", "45s". */
export function formatDuration(seconds: number): string {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}
