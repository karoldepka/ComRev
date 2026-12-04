/**
 * Folding animation of tree rows (Workflowy-like): collapsing, the children slide up under their parent and
 * vanish behind its bottom edge while the rows below follow; expanding, they slide out from under it.
 *
 * The collapse is applied at once (cursor and keys act on the new rows); the children shown folding away are
 * inert copies of their <tr>s, put back for the animation. Only rows on screen are animated.
 */

const DURATION_MS = 200;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';
/** Rows being clipped (CSS: `tr.row-folding > td { clip-path: inset(var(--fold-clip) 0 0 0) }`). */
const FOLDING_CLASS = 'row-folding';
const GHOST_CLASS = 'row-fold-ghost';

type Range = { top: number; bottom: number };

/** Rows shown before a fold: all keys (in order), and the <tr>s on screen (to copy the ones that go). */
export type FoldSnapshot = { order: string[]; onScreen: Map<string, HTMLTableRowElement> };

/** A running fold animation: `finish()` ends it at once (e.g. before the next one). */
export type RunningFold = { finish: () => void; finished: Promise<void> };

type Kind = 'stay' | 'ghost' | 'new';
type Slot = { tr: HTMLTableRowElement; kind: Kind; top: number; height: number };
/** A row's motion: translateY from/to; for rows in a run that opens / closes, its place in that run. */
type Motion = { slot: Slot; from: number; to: number; run?: { offset: number; height: number } };

const rowKey = (tr: HTMLTableRowElement) => tr.dataset.pathKey;
export const keyedRows = (tbody: HTMLTableSectionElement) =>
  Array.from(tbody.rows).filter((tr) => rowKey(tr) !== undefined && !tr.classList.contains(GHOST_CLASS));

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The part of the screen where `element` can be seen (its scrolling ancestor, within the window). */
function visibleRange(element: Element): Range {
  let top = 0;
  let bottom = window.innerHeight;
  let node = element.parentElement;
  while (node && !['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) node = node.parentElement;
  if (node) {
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
}

const overlaps = (a: Range, b: Range) => a.top < b.bottom && a.bottom > b.top;

export function snapshotRows(tbody: HTMLTableSectionElement): FoldSnapshot {
  const screen = visibleRange(tbody);
  const order: string[] = [];
  const onScreen = new Map<string, HTMLTableRowElement>();
  for (const tr of keyedRows(tbody)) {
    const key = rowKey(tr)!;
    order.push(key);
    const rect = tr.getBoundingClientRect();
    if (overlaps(rect, screen)) onScreen.set(key, tr);
  }
  return { order, onScreen };
}

/** An inert copy of a row that went (no keys or ids: lookups must never find it). */
function ghostOf(tr: HTMLTableRowElement): HTMLTableRowElement {
  const ghost = tr.cloneNode(true) as HTMLTableRowElement;
  for (const element of [ghost, ...Array.from(ghost.querySelectorAll('*'))]) {
    element.removeAttribute('data-key');
    element.removeAttribute('data-path-key');
    element.removeAttribute('id');
  }
  ghost.classList.add(GHOST_CLASS);
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');
  return ghost;
}

/** Puts copies of the on-screen rows that went back where they were (after the row before them that stayed). */
function insertGhosts(tbody: HTMLTableSectionElement, snapshot: FoldSnapshot): HTMLTableRowElement[] {
  const current = new Map(keyedRows(tbody).map((tr) => [rowKey(tr)!, tr]));
  const ghosts: HTMLTableRowElement[] = [];
  let insertAfter: HTMLTableRowElement | null = null;
  for (const key of snapshot.order) {
    const stayed = current.get(key);
    if (stayed) {
      insertAfter = stayed;
      continue;
    }
    const gone = snapshot.onScreen.get(key);
    if (!gone || !insertAfter) continue;
    const ghost = ghostOf(gone);
    insertAfter.after(ghost);
    insertAfter = ghost;
    ghosts.push(ghost);
  }
  return ghosts;
}

function slotsOf(tbody: HTMLTableSectionElement, oldKeys: Set<string>): Slot[] {
  return Array.from(tbody.rows).flatMap((tr): Slot[] => {
    const isGhost = tr.classList.contains(GHOST_CLASS);
    const key = rowKey(tr);
    if (!isGhost && key === undefined) return [];
    const kind: Kind = isGhost ? 'ghost' : oldKeys.has(key!) ? 'stay' : 'new';
    const rect = tr.getBoundingClientRect();
    return [{ tr, kind, top: rect.top, height: rect.height }];
  });
}

/**
 * Where each row moves. Closing runs (ghosts) slide up by their height and leave; opening runs (new rows)
 * start that much higher; every row below shifts with them.
 */
function motionsOf(slots: Slot[]): Motion[] {
  const motions: Motion[] = [];
  let closedAbove = 0;
  let openedAbove = 0;
  for (let index = 0; index < slots.length;) {
    const kind = slots[index].kind;
    let end = index;
    while (end < slots.length && slots[end].kind === kind) end++;
    const run = slots.slice(index, end);
    const height = run.reduce((sum, slot) => sum + slot.height, 0);
    let offset = 0;
    for (const slot of run) {
      if (kind === 'stay') motions.push({ slot, from: -openedAbove, to: -closedAbove });
      else if (kind === 'ghost') motions.push({ slot, from: -openedAbove, to: -(closedAbove + height), run: { offset, height } });
      else motions.push({ slot, from: -(openedAbove + height), to: -closedAbove, run: { offset, height } });
      offset += slot.height;
    }
    if (kind === 'ghost') closedAbove += height;
    if (kind === 'new') openedAbove += height;
    index = end;
  }
  return motions;
}

/** How much of a row's top is hidden behind the edge its run folds into, at points of the animation. */
function clipStops(motion: Motion): { offset: number; clip: number }[] {
  const { run, slot } = motion;
  if (!run || run.height <= 0) return [];
  const startHidden = run.offset / run.height;
  const endHidden = (run.offset + slot.height) / run.height;
  const closing = [
    { offset: 0, clip: 0 },
    { offset: startHidden, clip: 0 },
    { offset: endHidden, clip: slot.height },
    { offset: 1, clip: slot.height },
  ];
  if (motion.slot.kind === 'ghost') return closing;
  return closing.map(({ offset, clip }) => ({ offset: 1 - offset, clip })).reverse();
}

function animateRow(motion: Motion): Animation {
  const translate = (progress: number) => `translateY(${motion.from + (motion.to - motion.from) * progress}px)`;
  const stops = clipStops(motion);
  const keyframes: Keyframe[] = stops.length > 0
    ? stops.map(({ offset, clip }) => ({ offset, transform: translate(offset), '--fold-clip': `${clip}px` }))
    : [{ transform: translate(0) }, { transform: translate(1) }];
  if (stops.length > 0) motion.slot.tr.classList.add(FOLDING_CLASS);
  return motion.slot.tr.animate(keyframes, { duration: DURATION_MS, easing: EASING, fill: 'forwards' });
}

/** Rows that move (or fold) and are on screen at some point of it. */
function seenMoving(motion: Motion, screen: Range): boolean {
  const moves = motion.from !== 0 || motion.to !== 0 || motion.run !== undefined;
  const { top, height } = motion.slot;
  const span = { top: top + Math.min(motion.from, motion.to), bottom: top + Math.max(motion.from, motion.to) + height };
  return moves && overlaps(span, screen);
}

/**
 * Right after the fold was rendered (before paint): animates from `snapshot` (the rows before) to now.
 * Null when there is nothing to animate.
 */
export function animateFold(tbody: HTMLTableSectionElement, snapshot: FoldSnapshot): RunningFold | null {
  if (prefersReducedMotion()) return null;
  const ghosts = insertGhosts(tbody, snapshot);
  const screen = visibleRange(tbody);
  const motions = motionsOf(slotsOf(tbody, new Set(snapshot.order))).filter((motion) => seenMoving(motion, screen));
  if (motions.length === 0) {
    ghosts.forEach((ghost) => ghost.remove());
    return null;
  }
  const animations = motions.map(animateRow);
  let done = false;
  let resolveFinished = () => {};
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const finish = () => {
    if (done) return;
    done = true;
    animations.forEach((animation) => animation.cancel());
    motions.forEach((motion) => motion.slot.tr.classList.remove(FOLDING_CLASS));
    ghosts.forEach((ghost) => ghost.remove());
    resolveFinished();
  };
  Promise.all(animations.map((animation) => animation.finished)).then(finish, finish);
  return { finish, finished };
}
