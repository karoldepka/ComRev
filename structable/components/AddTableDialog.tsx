'use client';

import CellEditor from './CellEditor';
import { plainText } from '../utils/richText';
import DialogCloseButton from './ui/DialogCloseButton';
import ChildClassesSection from './tree-table/ChildClassesSection';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getSyncClient } from '../services/syncClient';
import type { RowClass } from '../types/table';
import logger from '../utils/logger';

const ALLOW_TABLE_NAME_UPPERCASE =
  process.env.NEXT_PUBLIC_ALLOW_TABLE_NAME_UPPERCASE === 'true';

export type AddTablePayload = {
  title: string;
  tagline: string | null;
  description: string | null;
  customId: string | null;
  /** The classes its items are (the first: what a new item gets); null: a new class named after the table. */
  classIds: string[] | null;
  /** The classes its sub-items may be; null: the same as its items. */
  childClassIds: string[] | null;
};

/** Every class, for choosing what a new table's items and sub-items are (none shown until loaded). */
function useAllClasses(): RowClass[] {
  const [classes, setClasses] = useState<RowClass[]>([]);
  useEffect(() => {
    let active = true;
    getSyncClient()
      .then((client) => client.fetchRowClasses('classes'))
      .then((loaded) => { if (active) setClasses(loaded); })
      .catch((error: unknown) => logger.warn({ error: String(error) }, 'new table: could not load the classes'));
    return () => { active = false; };
  }, []);
  return classes;
}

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
  const classes = useAllClasses();
  const [classIds, setClassIds]       = useState<string[]>([]);
  const [childClassIds, setChildClassIds] = useState<string[]>([]);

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
      classIds: classIds.length > 0 ? classIds : null,
      childClassIds: childClassIds.length > 0 ? childClassIds : null,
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

        {classes.length > 0 && (
          <div className="dialog-class-choices">
            <ChildClassesSection
              classes={classes}
              childClassIds={classIds}
              onChange={(ids) => setClassIds(ids ?? [])}
              heading="Items are"
              newLabel={(className) => `New items are ${className} items`}
              hint={(defaultName) => (defaultName
                ? `A new item is a ${defaultName} (change it with “new”).`
                : 'None ticked: a new class, named after the table.')}
            />
            <ChildClassesSection
              classes={classes}
              childClassIds={childClassIds}
              onChange={(ids) => setChildClassIds(ids ?? [])}
              hint={(defaultName) => (defaultName
                ? `A new sub-item is a ${defaultName} (change it with “new”).`
                : 'None ticked: the same as the items.')}
            />
          </div>
        )}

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
