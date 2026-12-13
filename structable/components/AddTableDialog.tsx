'use client';

import CellEditor from './CellEditor';
import { plainText } from '../utils/richText';
import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const ALLOW_TABLE_NAME_UPPERCASE =
  process.env.NEXT_PUBLIC_ALLOW_TABLE_NAME_UPPERCASE === 'true';

export type AddTablePayload = {
  title: string;
  tagline: string | null;
  description: string | null;
  customId: string | null;
};

type Props = {
  onConfirm: (payload: AddTablePayload) => void;
  onClose: () => void;
};

export default function AddTableDialog({ onConfirm, onClose }: Props) {
  const [title, setTitle]             = useState('');
  const [tagline, setTagline]         = useState('');
  const [description, setDescription] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId]       = useState('');

  const idPattern = ALLOW_TABLE_NAME_UPPERCASE ? /^[a-zA-Z0-9_-]+$/ : /^[a-z0-9_-]+$/;
  const idClean   = ALLOW_TABLE_NAME_UPPERCASE ? /[^a-zA-Z0-9_-]/g  : /[^a-z0-9_-]/g;
  const idHint    = ALLOW_TABLE_NAME_UPPERCASE
    ? 'Only letters, numbers, _ and - allowed'
    : 'Only lowercase letters, numbers, _ and - allowed';

  // Suggested human-readable id; lowercase before stripping, or capitals would be dropped.
  const suggestedId = (ALLOW_TABLE_NAME_UPPERCASE ? title : title.toLowerCase())
    .trim()
    .replace(/\s+/g, '_')
    .replace(idClean, '');

  const idError: string | null = (() => {
    if (!showAdvanced || !customId.trim()) return null;
    if (!idPattern.test(customId.trim())) return idHint;
    return null;
  })();

  const canSubmit = title.trim().length > 0 && !idError;

  const handleSubmit = () => {
    if (!canSubmit) return;
    onConfirm({
      title: title.trim(),
      tagline: tagline.trim() || null,
      description: description.trim() || null,
      customId: customId.trim() || null,
    });
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="New table"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">New table</h2>

        <label className="dialog-field">
          <span className="dialog-label">Full Name</span>
          <CellEditor
            value={title}
            className="dialog-cell-editor"
            aria-label="Full Name"
            placeholder="e.g. My comparison"
            imagesRefused="A table's name can't hold images."
            onInput={(text) => setTitle(plainText(text))}
            onCommit={() => { if (canSubmit) handleSubmit(); }}
            onCancel={onClose}
          />
        </label>

        <label className="dialog-field">
          <span className="dialog-label">
            Tagline
            <span className="dialog-hint"> — optional</span>
          </span>
          <input
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
            placeholder="e.g. A side-by-side comparison of open-source tools"
          />
          <span className="dialog-hint" style={{ marginTop: 4, display: 'block' }}>
            A tagline is a short memorable phrase that describes a brand, product, person, project, or idea.
          </span>
        </label>

        <label className="dialog-field">
          <span className="dialog-label">
            Description
            <span className="dialog-hint"> — optional</span>
          </span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this table for?"
            rows={2}
          />
        </label>

        <button
          type="button"
          className="dialog-advanced-toggle"
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>

        {showAdvanced && (
          <label className="dialog-field">
            <span className="dialog-label">
              Table ID
              <span className="dialog-hint"> — optional; empty = auto-generated id</span>
            </span>
            <input
              value={customId}
              onChange={(e) => setCustomId(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
              placeholder={suggestedId ? `e.g. ${suggestedId}` : 'auto-generated nanoid'}
            />
            {idError && <span className="dialog-error">{idError}</span>}
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="dialog-btn-primary"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            Create table
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
