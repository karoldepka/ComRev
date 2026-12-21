/**
 * The slideshow of a table's nodes (one node at a time, big): which node comes next, in which order, and what the
 * keys do. Pure, so it is tested without a browser (slideshowModel.test.ts).
 */

import type { DataRow } from '../../types/table';
import { childIdsOf } from '../../services/rowTree';
import type { TreeRow } from './columns';

/** A node to show: its row, and its ancestors (top-down) for the line above its name. */
export type Slide = { rowId: string; row: DataRow; ancestors: DataRow[] };

/**
 * The slides of a table view: its nodes in the order shown, each once (a node under two parents: the first place),
 * the ones folded inside a collapsed node too (in their place under it), or only `wanted` ones (the selection).
 * `above`: ancestors of a top-level node that the view does not show (a zoom, a filter match).
 */
export function slidesOf(
  treeRows: readonly TreeRow[],
  rowById: ReadonlyMap<string, DataRow>,
  above: (rowId: string) => DataRow[],
  wanted: ReadonlySet<string> | null,
): Slide[] {
  const slides: Slide[] = [];
  const seen = new Set<string>();
  const add = (rowId: string, row: DataRow, ancestors: DataRow[]) => {
    if (seen.has(rowId)) return false;
    seen.add(rowId);
    if (!wanted || wanted.has(rowId)) slides.push({ rowId, row, ancestors });
    return true;
  };
  const addFolded = (parent: DataRow, ancestors: DataRow[]) => {
    for (const childId of childIdsOf(parent)) {
      const child = rowById.get(childId);
      if (child && add(childId, child, ancestors)) addFolded(child, [...ancestors, child]);
    }
  };
  for (const treeRow of treeRows) {
    const pathIds = treeRow.pathKey.split('/');
    const ancestors = [
      ...above(pathIds[0]),
      ...pathIds.slice(0, -1).map((id) => rowById.get(id)).filter((row): row is DataRow => row !== undefined),
    ];
    if (add(treeRow.rowId, treeRow.row, ancestors) && treeRow.hasChildren && !treeRow.isExpanded) {
      addFolded(treeRow.row, [...ancestors, treeRow.row]);
    }
  }
  return slides;
}

/** Seconds per slide when playing; 0: by hand only. */
export const SLIDE_SECONDS = [0, 5, 10, 15, 30, 60] as const;

export type SlideshowPrefs = {
  /** Seconds a slide shows while playing (one of SLIDE_SECONDS). */
  seconds: number;
  /** Nodes in a random order (the same order until shuffled again) instead of the table's. */
  shuffle: boolean;
  /** The node's other cells (the columns shown in the table) under its name. */
  details: boolean;
  /** Where the node is: its ancestors (up to its parent, not itself), as a breadcrumb above its name. */
  path: boolean;
  /** A picture made from each node's name behind it (services/slidePictures.ts: its words are sent to Pollinations.ai). */
  pictures: boolean;
};

export const DEFAULT_SLIDESHOW_PREFS: SlideshowPrefs = { seconds: 10, shuffle: false, details: true, path: true, pictures: false };

/** Only the node's full name on a slide: no breadcrumb above it, no other cells under it. */
export const showsNameOnly = (prefs: SlideshowPrefs): boolean => !prefs.details && !prefs.path;

/** "Name only" toggled: everything hidden but the name, or (from there) the breadcrumb and the other cells back. */
export const nameOnlyToggled = (prefs: SlideshowPrefs): Pick<SlideshowPrefs, 'details' | 'path'> => {
  const show = showsNameOnly(prefs);
  return { details: show, path: show };
};

/** A small seeded random generator (mulberry32): the same seed, the same order. */
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** `ids` shuffled (Fisher–Yates), the same for the same seed. */
export function shuffled<T>(ids: readonly T[], seed: number): T[] {
  const random = randomFrom(seed);
  const order = [...ids];
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other], order[index]];
  }
  return order;
}

/** The nodes in the order shown: the table's, or shuffled by `seed` (null: not shuffled). */
export function slideOrder(ids: readonly string[], seed: number | null): string[] {
  return seed === null ? [...ids] : shuffled(ids, seed);
}

/** `index` moved by `step`, going round from the last slide to the first and back. */
export function steppedIndex(index: number, step: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + step) % count) + count) % count;
}

/**
 * Where the show is now: the shown node's place in `order`; when that node is gone (deleted, filtered out), the
 * place it was at (the node that took it), so the show goes on from there.
 */
export function currentIndex(order: readonly string[], currentId: string | null, lastIndex: number): number {
  const index = currentId === null ? -1 : order.indexOf(currentId);
  if (index >= 0) return index;
  return Math.min(Math.max(lastIndex, 0), Math.max(order.length - 1, 0));
}

export type SlideAction =
  | 'next' | 'previous' | 'first' | 'last' | 'edit' | 'close'
  | 'play' | 'shuffle' | 'details' | 'path' | 'nameOnly' | 'fullScreen' | 'pictures' | 'focus';

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const PLAIN_KEYS: Record<string, SlideAction> = {
  ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next',
  ArrowLeft: 'previous', ArrowUp: 'previous', PageUp: 'previous', Backspace: 'previous',
  Home: 'first', End: 'last',
  Enter: 'edit', F2: 'edit',
  Escape: 'close',
  p: 'play', s: 'shuffle', d: 'details', b: 'path', n: 'nameOnly', f: 'fullScreen', i: 'pictures', h: 'focus',
};

/** What a key does in the show (not while editing); undefined: nothing. Shift+Space goes back, as in a browser. */
export function slideActionOf(event: KeyLike): SlideAction | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  if (event.key === ' ' && event.shiftKey) return 'previous';
  if (event.shiftKey && event.key.length > 1) return undefined;
  return PLAIN_KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
}

/** A swipe of `dx` pixels across: the next slide (to the left), the one before (to the right), or none. */
export function swipeAction(dx: number, dy: number): SlideAction | undefined {
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return undefined;
  return dx < 0 ? 'next' : 'previous';
}
