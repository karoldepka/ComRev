import { useAutoAnimate } from '@formkit/auto-animate/react';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { animateFold, snapshotRows, type FoldSnapshot, type RunningFold } from './rowFold';

/** More rows appearing/disappearing at once than this is paging or filtering, not an edit: no animation. */
const MAX_ANIMATED_ROW_CHANGES = 5;
/** Measuring every row on each change gets costly on big pages. */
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
 * (see rowFold.ts) instead.
 */
export function useRowAnimations(rowKeys: readonly string[]) {
  const animateRef = useRef(false);
  const previousKeysRef = useRef<Set<string> | null>(null);
  const tbodyElementRef = useRef<HTMLTableSectionElement | null>(null);
  const foldSnapshotRef = useRef<FoldSnapshot | null>(null);
  const runningFoldRef = useRef<RunningFold | null>(null);

  // Runs after React's DOM commit but before auto-animate's MutationObserver callback (a microtask).
  useLayoutEffect(() => {
    if (startFold()) return;
    const current = new Set(rowKeys);
    const previous = previousKeysRef.current;
    const changed = previous ? countChangedKeys(previous, current) : Infinity;
    animateRef.current = rowKeys.length <= MAX_ANIMATED_ROWS && changed <= MAX_ANIMATED_ROW_CHANGES;
    previousKeysRef.current = current;
  }, [rowKeys]); // eslint-disable-line react-hooks/exhaustive-deps -- startFold reads only refs

  const [tbodyRef, setAutoAnimateEnabled] = useAutoAnimate<HTMLTableSectionElement>((element, action, oldCoords, newCoords) => {
    if (!animateRef.current || action === 'remove') return noAnimation(element);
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
  const setTbody = useCallback((element: HTMLTableSectionElement | null) => {
    tbodyElementRef.current = element;
    tbodyRef(element);
  }, [tbodyRef]);
  return { tbodyRef: setTbody, prepareFold };
}
