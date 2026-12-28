'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  columnLabel: string;
  /** How many columns go (default 1): the title and text say "columns" for more. */
  columnCount?: number;
  /** Cells holding a value in the column: null while counting; left out when not known. */
  valuesCount?: number | null;
  /** Remarks and flags that go with the column; left out when not known (the sentence is then omitted). */
  notesCount?: number;
  commentsCount?: number;
  flagsCount?: number;
  onConfirm: () => void;
  onCancel: () => void;
};

export default function ColumnDeleteConfirmDialog({
  columnLabel, columnCount = 1, valuesCount, notesCount, commentsCount, flagsCount, onConfirm, onCancel,
}: Props) {
  const plural = columnCount > 1;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onCancel]);

  if (typeof document === 'undefined') return null;

  const n = (count: number, singular: string, plural: string) =>
    `${count} ${count === 1 ? singular : plural}`;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onCancel}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={plural ? 'Delete columns' : 'Delete column'}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onCancel} />
        <h2 className="dialog-title">{plural ? `Delete ${columnCount} columns?` : 'Delete column?'}</h2>
        <p className="dialog-body">
          Do you want to delete the {plural ? 'columns' : 'column'} <strong>{columnLabel}</strong>?
          {commentsCount !== undefined && notesCount !== undefined && flagsCount !== undefined && (
            <>
              {' '}This will also delete{' '}
              {valuesCount !== undefined && (
                <>
                  <strong>{valuesCount === null ? 'its values (counting…)' : n(valuesCount, 'value', 'values')}</strong>,{' '}
                </>
              )}
              <strong>{n(commentsCount, 'comment', 'comments')}</strong>,{' '}
              <strong>{n(notesCount, 'note', 'notes')}</strong>, and{' '}
              <strong>{n(flagsCount, 'flag', 'flags')}</strong>.
            </>
          )}
          {' '}Undo (Ctrl+Z) brings {plural ? 'them' : 'it'} back with {plural ? 'their' : 'its'} values, as long as this page is open.
        </p>
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="dialog-btn-danger" onClick={onConfirm}>
            Delete
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
