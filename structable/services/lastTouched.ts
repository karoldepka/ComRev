/**
 * When Last Touched (a node opened or edited): the pure rules, shared by the queued overlay and services/nodeTouches.ts
 * (which sends touches). No imports of the sync client here: it imports the overlay.
 */
import { TABLES_REGISTRY } from './sharing';
import { isVirtualTableId } from './virtualTables';

/** The node's column: when it was last opened or edited. */
export const WHEN_LAST_TOUCHED = 'when_last_touched';

/** The times of a node made at `when`: it is last changed and last touched when it is made, as the server starts it. */
export const madeAt = (when: string) => ({ when_created: when, when_last_modified: when, [WHEN_LAST_TOUCHED]: when });

/** Touches of one node closer together than this are sent once. */
export const TOUCH_INTERVAL_MS = 60_000;

/** Whether touching `rowId` at `now` is worth sending: none sent for it from here within TOUCH_INTERVAL_MS. */
export function touchDue(sent: ReadonlyMap<string, number>, rowId: string, now: number): boolean {
  const last = sent.get(rowId);
  return last === undefined || now - last >= TOUCH_INTERVAL_MS || now < last;
}

/** Whether a row of this table is a node that can be touched (not a table of the list, not a device-made row). */
export const touchable = (tableId: string, rowId: string): boolean =>
  Boolean(tableId && rowId) && tableId !== TABLES_REGISTRY && !isVirtualTableId(tableId);

/** The later of two times (ISO strings, either may be missing): what a cell of When Last Touched keeps. */
export function laterTime(stored: unknown, incoming: unknown): unknown {
  const storedMs = typeof stored === 'string' ? Date.parse(stored) : NaN;
  const incomingMs = typeof incoming === 'string' ? Date.parse(incoming) : NaN;
  if (Number.isNaN(incomingMs)) return stored;
  return Number.isNaN(storedMs) || incomingMs > storedMs ? incoming : stored;
}
