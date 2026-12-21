import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The place in the page's top bar (TableToolbar) where the table puts its own bar (the breadcrumb, totals, pivots):
 * one row instead of two. A table without a top bar (embedded) keeps its bar above itself.
 */
export const TABLE_BAR_SLOT_ID = 'table-bar-slot';

/** `children` in `slot` when there is one, else where they are. */
export function InSlot({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return slot ? createPortal(children, slot) : children;
}
