/**
 * Moving nodes glide to their new place. A moved node shows under a new path, so React renders it as a new
 * <tr> (rows are keyed by path); it is matched to where its node was shown before and glides from there
 * (and its indent slides to the new depth).
 */

import { keyedRows } from './rowFold';
import { motionAllowed } from '../services/settings';

const DURATION_MS = 260;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

/** Each row's place in the table (by path key; scroll-independent). */
export type RowTops = Map<string, number>;

const rowIdOf = (pathKey: string) => pathKey.slice(pathKey.lastIndexOf('/') + 1);
const depthOf = (pathKey: string) => pathKey.split('/').length - 1;

export function rowTops(tbody: HTMLTableSectionElement): RowTops {
  return new Map(keyedRows(tbody).map((tr) => [tr.dataset.pathKey!, tr.offsetTop]));
}

/**
 * Rows shown under a new path whose node was shown under another path that is gone (moved): new key → old
 * key. A node that was shown several times is not matched (which one moved is unknown).
 */
export function movedRows(previous: RowTops, currentKeys: readonly string[]): Map<string, string> {
  const current = new Set(currentKeys);
  const goneByRowId = new Map<string, string | null>();
  for (const key of previous.keys()) {
    if (current.has(key)) continue;
    const rowId = rowIdOf(key);
    goneByRowId.set(rowId, goneByRowId.has(rowId) ? null : key);
  }
  const moved = new Map<string, string>();
  for (const key of currentKeys) {
    if (previous.has(key)) continue;
    const oldKey = goneByRowId.get(rowIdOf(key));
    if (oldKey) moved.set(key, oldKey);
  }
  return moved;
}

/** Width of one indent level: the table's `--tree-indent` (px, rem or em) in pixels. */
function indentPx(tbody: HTMLTableSectionElement): number {
  const style = getComputedStyle(tbody);
  const value = style.getPropertyValue('--tree-indent').trim();
  const amount = parseFloat(value) || 0;
  if (value.endsWith('rem')) return amount * parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (value.endsWith('em')) return amount * parseFloat(style.fontSize);
  return amount;
}

/** Glides the moved rows from where they were (at most a screen away). Returns the rows animated. */
export function glideMovedRows(tbody: HTMLTableSectionElement, previous: RowTops, moved: Map<string, string>): HTMLTableRowElement[] {
  if (moved.size === 0 || !motionAllowed()) return [];
  const maxDistance = window.innerHeight;
  const indent = indentPx(tbody);
  const animated: HTMLTableRowElement[] = [];
  for (const tr of keyedRows(tbody)) {
    const key = tr.dataset.pathKey!;
    const oldKey = moved.get(key);
    const oldTop = oldKey === undefined ? undefined : previous.get(oldKey);
    if (oldKey === undefined || oldTop === undefined) continue;
    const deltaY = Math.max(-maxDistance, Math.min(maxDistance, oldTop - tr.offsetTop));
    const deltaX = (depthOf(oldKey) - depthOf(key)) * indent;
    const timing = { duration: DURATION_MS, easing: EASING };
    if (deltaY !== 0) tr.animate([{ transform: `translateY(${deltaY}px)` }, { transform: 'none' }], timing);
    const controls = tr.querySelector<HTMLElement>('.tree-row-controls');
    if (deltaX !== 0 && controls) controls.animate([{ transform: `translateX(${deltaX}px)` }, { transform: 'none' }], timing);
    animated.push(tr);
  }
  return animated;
}
