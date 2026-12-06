import { BehaviorSubject } from 'rxjs';
import type { ClassBadge } from '../components/tree-table/classBadges';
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
  /** Its classes when last seen: their icons show before the name, in any table. */
  classIds?: string[];
  /** Its classes' icons when last seen: shown while the classes are not loaded. */
  badges?: ClassBadge[];
};

/** How a pinned node looks: what its chip shows. */
export type PinLook = Pick<ToolbarPin, 'title' | 'classIds' | 'badges'>;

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

const sameLook = (pin: ToolbarPin, look: PinLook): boolean =>
  pin.title === look.title
  && JSON.stringify(pin.classIds ?? []) === JSON.stringify(look.classIds ?? [])
  && JSON.stringify(pin.badges ?? []) === JSON.stringify(look.badges ?? []);

/** Keeps the pins' names and class icons current with the nodes as `tableId` shows them (`lookOf` undefined = not loaded). */
export function refreshPins(tableId: string, lookOf: (rowId: string) => PinLook | undefined): void {
  const pins = toolbarPins$.value;
  let changed = false;
  const next = pins.map((pin) => {
    const look = pin.tableId === tableId ? lookOf(pin.rowId) : undefined;
    if (!look || sameLook(pin, look)) return pin;
    changed = true;
    return { ...pin, ...look };
  });
  if (changed) save(next);
}

// Another tab pinned or unpinned: follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) toolbarPins$.next(load());
  });
}
