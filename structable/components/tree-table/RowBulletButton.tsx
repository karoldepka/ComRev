'use client';

import type { MouseEvent } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { CircleDot } from 'lucide-react';
import type { ClassBadge } from './classBadges';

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
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
};

function Badge({ badge }: { badge: ClassBadge }) {
  if (badge.icon) return <span className="row-handle-icon" aria-hidden>{badge.icon}</span>;
  return (
    <span className="row-handle-initial" style={{ background: badge.color }} aria-hidden>
      {badge.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

/**
 * A node's handle: shows its classes' icons (a plain bullet when it has none).
 * Click opens the row menu; drag (press and hold on touch) reorders the node among its siblings.
 */
export default function RowBulletButton({ pathKey, label, badges, timing = false, trackedLabel, onClick }: Props) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: pathKey });
  const visible = badges.slice(0, MAX_VISIBLE_BADGES);
  const hidden = badges.length - visible.length;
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
      ].filter(Boolean).join(' ')}
      aria-label={[label, classNames && `(${classNames})`, timing && 'timer running'].filter(Boolean).join(' ')}
      title={[classNames && `${classNames}.`, timing ? 'Timer running.' : '', trackedLabel && `${trackedLabel}.`, 'Row actions (drag to reorder)']
        .filter(Boolean).join(' ')}
      onClick={onClick}
    >
      {visible.length === 0 ? (
        <CircleDot size={13} />
      ) : (
        <>
          {visible.map((badge) => <Badge key={badge.id} badge={badge} />)}
          {hidden > 0 && <span className="row-handle-more" aria-hidden>+{hidden}</span>}
        </>
      )}
    </button>
  );
}
