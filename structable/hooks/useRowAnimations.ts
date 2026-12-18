import { useAutoAnimate } from '@formkit/auto-animate/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { animateFold, snapshotRows, type FoldSnapshot, type RunningFold } from './rowFold';
import { glideMovedRows, movedRows, rowTops, type RowTops } from './rowMove';
import { motionAllowed } from '../services/settings';

/** More rows appearing/disappearing at once than this is paging or filtering, not an edit: no animation. */
const MAX_ANIMATED_ROW_CHANGES = 5;
/**
 * Measuring every row on each change gets costly on big pages: a bigger table body is not given to auto-animate at
 * all (switching it off is not enough: it still measures, and puts each removed row back to animate it out).
 */
const MAX_ANIMATED_ROWS = 300;
const DURATION_MS = 220;

function countChangedKeys(previous: Set<string>, current: Set<string>): number {
  let changed = 0;
  current.forEach((key) => { if (!previous.has(key)) changed++; });
  previous.forEach((key) => { if (!current.has(key)) changed++; });
  return changed;
}

const noAnimation = (element: Element) => new KeyframeEffect(element, [], { duration: 0 });

/**
 * Ref for a <tbody> whose inserted rows fade in and whose moved rows glide to their new place.
 * Removals are left to the `row-deleting` CSS fade (auto-animate's removal takes the row out of
 * the table layout). `rowKeys` must be the rendered rows' React keys, memoized.
 * Respects prefers-reduced-motion (auto-animate's default).
 *
 * `prepareFold()`, called right before nodes are collapsed / expanded, makes that change fold smoothly
 * (see rowFold.ts) instead. Moved nodes (shown under a new path) glide from where they were (rowMove.ts).
 * `tbodyKey`: the <tbody>'s React key; it changes when the rows get too many to animate (or few enough again), so
 * a fresh table body is given to auto-animate, or not.
 */
export function useRowAnimations(rowKeys: readonly string[]) {
  const animateRef = useRef(false);
  const previousKeysRef = useRef<Set<string> | null>(null);
  const tbodyElementRef = useRef<HTMLTableSectionElement | null>(null);
  const foldSnapshotRef = useRef<FoldSnapshot | null>(null);
  const runningFoldRef = useRef<RunningFold | null>(null);
  /** Where rows were before the change being rendered (refreshed after each change and on user input). */
  const rowTopsRef = useRef<RowTops>(new Map());
  /** Rows gliding from their old place (auto-animate must not fade them in). */
  const glidingRef = useRef(new WeakSet<Element>());

  const rememberRowTops = useCallback(() => {
    const tbody = tbodyElementRef.current;
    if (tbody && !runningFoldRef.current) rowTopsRef.current = rowTops(tbody);
  }, []);

  // Runs after React's DOM commit but before auto-animate's MutationObserver callback (a microtask).
  useLayoutEffect(() => {
    const moved = movedRows(rowTopsRef.current, rowKeys);
    // A node moved (e.g. indented, which also expands its new parent): it glides rather than folds.
    if (moved.size > 0) foldSnapshotRef.current = null;
    if (startFold()) return;
    const current = new Set(rowKeys);
    const previous = previousKeysRef.current;
    const tbody = tbodyElementRef.current;
    // A moved node counts as no change (it leaves one path and shows under another).
    const changed = previous ? countChangedKeys(previous, current) - 2 * moved.size : Infinity;
    animateRef.current = rowKeys.length <= MAX_ANIMATED_ROWS && changed <= MAX_ANIMATED_ROW_CHANGES;
    if (tbody && animateRef.current) glideMovedRows(tbody, rowTopsRef.current, moved).forEach((tr) => glidingRef.current.add(tr));
    previousKeysRef.current = current;
    rememberRowTops();
  }, [rowKeys]); // eslint-disable-line react-hooks/exhaustive-deps -- startFold reads only refs

  // The places before a change: user input comes before it (row heights also change without new rows).
  useEffect(() => {
    const options = { capture: true, passive: true };
    window.addEventListener('keydown', rememberRowTops, options);
    window.addEventListener('pointerdown', rememberRowTops, options);
    return () => {
      window.removeEventListener('keydown', rememberRowTops, options);
      window.removeEventListener('pointerdown', rememberRowTops, options);
    };
  }, [rememberRowTops]);

  const [tbodyRef, setAutoAnimateEnabled] = useAutoAnimate<HTMLTableSectionElement>((element, action, oldCoords, newCoords) => {
    if (!animateRef.current || action === 'remove' || glidingRef.current.has(element) || !motionAllowed()) return noAnimation(element);
    if (action === 'add') {
      return new KeyframeEffect(
        element,
        [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }],
        { duration: DURATION_MS, easing: 'ease-out' },
      );
    }
    const deltaX = (oldCoords?.left ?? 0) - (newCoords?.left ?? 0);
    const deltaY = (oldCoords?.top ?? 0) - (newCoords?.top ?? 0);
    if (deltaX === 0 && deltaY === 0) return noAnimation(element);
    return new KeyframeEffect(
      element,
      [{ transform: `translate(${deltaX}px, ${deltaY}px)` }, { transform: 'none' }],
      { duration: DURATION_MS, easing: 'ease-in-out' },
    );
  });

  /** The fold prepared for this render, if any: animated (auto-animate stays out of it until it ends). */
  function startFold(): boolean {
    const snapshot = foldSnapshotRef.current;
    const tbody = tbodyElementRef.current;
    foldSnapshotRef.current = null;
    if (!snapshot || !tbody) return false;
    previousKeysRef.current = new Set(rowKeys);
    animateRef.current = false;
    setAutoAnimateEnabled(false);
    const fold = animateFold(tbody, snapshot);
    runningFoldRef.current = fold;
    const resume = () => {
      if (runningFoldRef.current !== fold) return;
      runningFoldRef.current = null;
      rememberRowTops();
      // After auto-animate has seen the copies go (its MutationObserver), so it does not glide the rows.
      setTimeout(() => { if (!runningFoldRef.current) setAutoAnimateEnabled(true); }, 0);
    };
    if (fold) fold.finished.then(resume);
    else resume();
    return true;
  }

  /** Call right before changing which nodes are collapsed: the change then folds smoothly. */
  const prepareFold = useCallback(() => {
    runningFoldRef.current?.finish();
    const tbody = tbodyElementRef.current;
    if (!tbody) return;
    foldSnapshotRef.current = snapshotRows(tbody);
    // A change that shows no other rows renders nothing here: forget it before an unrelated render uses it.
    requestAnimationFrame(() => { foldSnapshotRef.current = null; });
  }, []);

  // Re-typed: auto-animate's RefCallback comes from another @types/react copy in the workspace.
  const animated = rowKeys.length <= MAX_ANIMATED_ROWS;
  const setTbody = useCallback((element: HTMLTableSectionElement | null) => {
    tbodyElementRef.current = element;
    tbodyRef(animated ? element : null);
  }, [tbodyRef, animated]);
  return { tbodyRef: setTbody, tbodyKey: animated ? 'animated' : 'plain', prepareFold };
}
