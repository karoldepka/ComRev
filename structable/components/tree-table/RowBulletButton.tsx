'use client';

import type { MouseEvent, ReactNode } from 'react';
import { useDraggable } from '@dnd-kit/core';

type Props = {
  /** The displayed row's tree path (unique even when a node shows under several parents). */
  pathKey: string;
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
};

/** A row's bullet: click opens the row menu; drag (press and hold on touch) reorders the row among its siblings. */
export default function RowBulletButton({ pathKey, label, onClick, children }: Props) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: pathKey });
  return (
    <button
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      type="button"
      className={isDragging ? 'row-object-button is-dragging' : 'row-object-button'}
      aria-label={label}
      title="Row actions (drag to reorder)"
      onClick={onClick}
    >
      {children}
    </button>
  );
}
