import { flushSync } from 'react-dom';
import logger from '../../utils/logger';

/**
 * A change to the tree's rows (indent, outdent, move) shows at once and then moves smoothly (FLIP): each row's
 * place is noted, the change is rendered right away, and every row that moved slides from where it was; a row
 * that arrives fades in. Nothing waits for a snapshot of the page (as a view transition would), so the change is
 * on screen in the same frame as the key press.
 */

const DURATION_MS = 220;
const EASING = 'cubic-bezier(0.2, 0.75, 0.25, 1)';
/** Below this a row did not really move (sub-pixel layout differences). */
const MIN_SHIFT_PX = 0.5;
/** More moved rows than this (a big subtree) just appear in place: animating each would cost more than it shows. */
const MAX_ANIMATED_ROWS = 300;
/** A change slower than this to show is logged as a warning (it should show in the frame of the key press). */
const SLOW_CHANGE_MS = 50;

type Place = { top: number; left: number };

const rowElements = (root: HTMLElement) => root.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-id]');
const contentOf = (row: HTMLTableRowElement) => row.querySelector<HTMLElement>('.tree-cell-content');

/** Where each shown node is: its row's top and its name's left edge (its depth). A node shown twice: its first. */
function placesOf(root: HTMLElement): Map<string, Place> {
  const places = new Map<string, Place>();
  rowElements(root).forEach((row) => {
    const id = row.dataset.rowId ?? '';
    if (places.has(id)) return;
    places.set(id, { top: row.getBoundingClientRect().top, left: contentOf(row)?.getBoundingClientRect().left ?? 0 });
  });
  return places;
}

const slide = (element: HTMLElement, from: string) =>
  element.animate([{ transform: from }, { transform: 'none' }], { duration: DURATION_MS, easing: EASING });

/** Applies `update` (React state changes) at once, then animates the rows from their old places to the new. */
export function changeRowsAnimated(root: HTMLElement | null, update: () => void): void {
  if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  const started = performance.now();
  const before = placesOf(root);
  const measured = performance.now();
  flushSync(update);
  const rendered = performance.now();
  const moves: (() => void)[] = [];
  const seen = new Set<string>();
  rowElements(root).forEach((row) => {
    const id = row.dataset.rowId ?? '';
    if (seen.has(id)) return;
    seen.add(id);
    const was = before.get(id);
    if (!was) {
      moves.push(() => row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION_MS, easing: EASING }));
      return;
    }
    const content = contentOf(row);
    const dy = was.top - row.getBoundingClientRect().top;
    const dx = content ? was.left - content.getBoundingClientRect().left : 0;
    if (Math.abs(dy) > MIN_SHIFT_PX) moves.push(() => slide(row, `translateY(${dy}px)`));
    if (content && Math.abs(dx) > MIN_SHIFT_PX) moves.push(() => slide(content, `translateX(${dx}px)`));
  });
  if (moves.length <= MAX_ANIMATED_ROWS) moves.forEach((move) => move());
  const total = performance.now() - started;
  const timing = `rows changed in ${Math.round(total)} ms (measure ${Math.round(measured - started)}, render ${Math.round(rendered - measured)}, ${moves.length} moves)`;
  if (total > SLOW_CHANGE_MS) logger.warn(`rowMotion: ${timing}`);
  else logger.debug(`rowMotion: ${timing}`);
}
