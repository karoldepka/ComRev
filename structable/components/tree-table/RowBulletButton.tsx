'use client';

import type { MouseEvent } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { CircleDot } from 'lucide-react';
import type { ClassBadge } from './classBadges';
import ClassBadgeIcons from './ClassBadgeIcons';

/** Badges shown on the handle; more classes show as "+N" (all are named in the tooltip). */
const MAX_VISIBLE_BADGES = 2;

type Props = {
  /** The displayed row's tree path (unique even when a node shows under several parents). */
  pathKey: string;
  label: string;
  /** The node's classes, in the row's order. */
  badges: ClassBadge[];
  /** A timer is running on this node. */
  timing?: boolean;
  /** e.g. "1h 05m tracked" (tooltip). */
  trackedLabel?: string;
  dragDisabled?: boolean;
  /** Why it may not be where it is, by the rules of the classes (nesting.ts); undefined: it may. */
  misplaced?: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
};

/**
 * A node's handle: shows its classes' icons (a plain bullet when it has none).
 * Click opens the row menu; drag (press and hold on touch) reorders the node among its siblings.
 */
export default function RowBulletButton({ pathKey, label, badges, timing = false, trackedLabel, dragDisabled = false, misplaced, onClick }: Props) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: pathKey, disabled: dragDisabled });
  const classNames = badges.map((badge) => badge.name).join(', ');
  return (
    <button
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      type="button"
      className={[
        'row-object-button',
        badges.length > 0 ? 'has-class-badges' : '',
        timing ? 'is-timing' : '',
        isDragging ? 'is-dragging' : '',
        misplaced ? 'is-misplaced' : '',
      ].filter(Boolean).join(' ')}
      aria-label={[label, classNames && `(${classNames})`, timing && 'timer running', misplaced && 'not allowed here'].filter(Boolean).join(' ')}
      title={[misplaced && `Not allowed here: ${misplaced}`, classNames && `${classNames}.`, timing ? 'Timer running.' : '', trackedLabel && `${trackedLabel}.`, 'Row actions (drag to reorder)']
        .filter(Boolean).join(' ')}
      onClick={onClick}
    >
      {badges.length === 0 ? (
        <CircleDot size={13} />
      ) : (
        <ClassBadgeIcons badges={badges} maxVisible={MAX_VISIBLE_BADGES} showOverflow />
      )}
    </button>
  );
}
