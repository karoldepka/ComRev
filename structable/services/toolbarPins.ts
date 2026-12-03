import { BehaviorSubject } from 'rxjs';
import logger from '../utils/logger';

/**
 * Nodes pinned to the top bar (e.g. "Current milestone"): one click away from any table. Kept on this device
 * (survives a reload, works offline) and shared live by its tabs.
 */
export type ToolbarPin = {
  /** Table (view) the node is opened in. */
  tableId: string;
  rowId: string;
  /** The node's name when last seen: shown while its table is not loaded. */
  title: string;
};

const STORAGE_KEY = 'structable.toolbarPins';

function load(): ToolbarPin[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? (value as ToolbarPin[]) : [];
  } catch (error) {
    logger.warn({ error: String(error) }, 'top bar pins: could not read the saved pins');
    return [];
  }
}

export const toolbarPins$ = new BehaviorSubject<ToolbarPin[]>(typeof window === 'undefined' ? [] : load());

function save(pins: ToolbarPin[]): void {
  toolbarPins$.next(pins);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pins));
  } catch (error) {
    logger.warn({ error: String(error) }, 'top bar pins: could not save the pins (kept for this tab only)');
  }
}

const samePin = (pin: ToolbarPin, tableId: string, rowId: string) => pin.tableId === tableId && pin.rowId === rowId;

export const isPinned = (pins: ToolbarPin[], tableId: string, rowId: string): boolean =>
  pins.some((pin) => samePin(pin, tableId, rowId));

/** Pins the node (at the end of the bar), or unpins it when it is pinned already. */
export function togglePin(pin: ToolbarPin): void {
  const pins = toolbarPins$.value;
  save(isPinned(pins, pin.tableId, pin.rowId)
    ? pins.filter((other) => !samePin(other, pin.tableId, pin.rowId))
    : [...pins, pin]);
}

export function unpin(tableId: string, rowId: string): void {
  save(toolbarPins$.value.filter((pin) => !samePin(pin, tableId, rowId)));
}

/** Keeps the pins' names current with the nodes as `tableId` shows them (`titleOf` undefined = not loaded). */
export function refreshPinTitles(tableId: string, titleOf: (rowId: string) => string | undefined): void {
  const pins = toolbarPins$.value;
  let changed = false;
  const next = pins.map((pin) => {
    const title = pin.tableId === tableId ? titleOf(pin.rowId) : undefined;
    if (title === undefined || title === pin.title) return pin;
    changed = true;
    return { ...pin, title };
  });
  if (changed) save(next);
}

// Another tab pinned or unpinned: follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) toolbarPins$.next(load());
  });
}
