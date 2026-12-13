'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  heading: string;
  /** What exactly will be deleted (and that it can be undone). */
  children: ReactNode;
  /** Still working out what will be deleted: Delete is disabled. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Confirms deleting nodes; says clearly what goes. Enter confirms, Escape cancels. */
export default function RowDeleteConfirmDialog({ heading, children, busy = false, onConfirm, onCancel }: Props) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onCancel]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onCancel}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={heading}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onCancel} />
        <h2 className="dialog-title">{heading}</h2>
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="dialog-btn-danger" autoFocus disabled={busy} onClick={onConfirm}>
            Delete
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
