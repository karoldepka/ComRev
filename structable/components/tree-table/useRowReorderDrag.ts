'use client';

import { useEffect, useRef, useState } from 'react';
import { MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import type { TreeRow } from './columns';
import { siblingTreeRows } from './outliner';

/** Where the dragged row would land: before/after a sibling row; `to` = its index in the siblings' final order. */
export type DropIndicator = { pathKey: string; edge: 'before' | 'after'; to: number };

/** Displayed <tr> of a tree row (rows carry `data-path-key`). */
const rowElement = (pathKey: string) =>
  document.querySelector<HTMLElement>(`tr[data-path-key="${CSS.escape(pathKey)}"]`);

/** Index in the siblings' final order for a pointer at `y`: how many other siblings sit above it. */
function dropTarget(others: TreeRow[], y: number): DropIndicator | null {
  if (others.length === 0) return null;
  let to = 0;
  for (const sibling of others) {
    const rect = rowElement(sibling.pathKey)?.getBoundingClientRect();
    if (rect && rect.top + rect.height / 2 < y) to++;
  }
  return to < others.length
    ? { pathKey: others[to].pathKey, edge: 'before', to }
    : { pathKey: others[others.length - 1].pathKey, edge: 'after', to };
}

/**
 * Drag a row's bullet to reorder it among its siblings (never out of its parent; use indent/outdent or "Move under…").
 * Mouse: drag after 5px (a click still opens the row menu). Touch: press and hold, then drag (a tap still opens the menu).
 */
export function useRowReorderDrag(treeRows: TreeRow[], moveRowTo: (pathKey: string, to: number) => void) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );
  const [activeRow, setActiveRow] = useState<TreeRow | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const pointerYRef = useRef(0);

  // Track the pointer ourselves: dnd-kit's delta does not include scrolling of the table while dragging.
  useEffect(() => {
    if (!activeRow) return;
    const others = siblingTreeRows(treeRows, activeRow).filter((row) => row.pathKey !== activeRow.pathKey);
    const update = (y: number) => {
      pointerYRef.current = y;
      setDropIndicator(dropTarget(others, y));
    };
    const onMouseMove = (e: MouseEvent) => update(e.clientY);
    const onTouchMove = (e: TouchEvent) => { if (e.touches[0]) update(e.touches[0].clientY); };
    const onScroll = () => update(pointerYRef.current);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [activeRow, treeRows]);

  const onDragStart = (event: DragStartEvent) => {
    const row = treeRows.find((candidate) => candidate.pathKey === String(event.active.id)) ?? null;
    const start = event.activatorEvent;
    pointerYRef.current = start instanceof MouseEvent ? start.clientY : (start as TouchEvent).touches?.[0]?.clientY ?? 0;
    setActiveRow(row);
  };

  const finish = () => {
    setActiveRow(null);
    setDropIndicator(null);
  };

  const onDragEnd = (_event: DragEndEvent) => {
    if (activeRow && dropIndicator) moveRowTo(activeRow.pathKey, dropIndicator.to);
    finish();
  };

  return { sensors, activeRow, dropIndicator, onDragStart, onDragEnd, onDragCancel: finish };
}
