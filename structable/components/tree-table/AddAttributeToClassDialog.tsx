'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import DialogCloseButton from '../ui/DialogCloseButton';
import type { ClassBadge } from './classBadges';
import ClassBadgeIcon from './ClassBadgeIcon';

type Props = {
  itemName: string;
  columnName: string;
  /** Classes that could get the attribute: the item's own first, then what they inherit from. */
  classes: ClassBadge[];
  onChoose: (badge: ClassBadge) => void;
  onClose: () => void;
};

/** Asked on an edit of a cell that is no attribute of its item: should one of the item's classes get it? */
export default function AddAttributeToClassDialog({ itemName, columnName, classes, onChoose, onClose }: Props) {
  const firstRef = useRef<HTMLButtonElement>(null);
  useEffect(() => firstRef.current?.focus(), []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const title = `Add “${columnName}” to a class?`;
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">{title}</h2>
        <p className="dialog-body">
          <strong>{itemName}</strong> has no attribute <strong>{columnName}</strong>. Add it to a class, and all items of
          that class and of its subclasses have it:
        </p>
        <div className="attribute-class-choices">
          {classes.map((badge, index) => (
            <button key={badge.id} ref={index === 0 ? firstRef : undefined} type="button" className="dialog-btn-secondary" onClick={() => onChoose(badge)}>
              <ClassBadgeIcon badge={badge} />
              <span>{badge.name}</span>
            </button>
          ))}
        </div>
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
