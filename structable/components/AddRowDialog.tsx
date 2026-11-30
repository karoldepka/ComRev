'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { nanoid } from 'nanoid';
import { useSimilarRows } from '../hooks/useSimilarRows';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import { rowTitle } from './tree-table/search';

export type AddRowPayload = {
  id: string;
  title: string;
  /** Chosen in the "Add under" dropdown (null = top level); absent when the dialog offers no choice. */
  parentId?: string | null;
};

/** A node the new row can go under; id null = the virtual root (top level of the table). */
export type ParentChoice = { id: string | null; label: string };

type Props = {
  onConfirm: (payload: AddRowPayload) => void;
  onClose: () => void;
  parentRows?: DataRow[];
  /** "Add under" options, the first preselected (the current view root, then its ancestors). */
  parentChoices?: ParentChoice[];
  /** Used to warn about existing rows with a similar Full Name. */
  api: SyncClient | null;
  tableId: string;
};

function titleToId(t: string): string {
  return t.trim().replace(/\s+/g, '_');
}

export default function AddRowDialog({ onConfirm, onClose, parentRows = [], parentChoices, api, tableId }: Props) {
  const [parentChoiceIndex, setParentChoiceIndex] = useState(0);
  const [title, setTitle]         = useState('');
  const similarRows = useSimilarRows(api, tableId, title);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId]   = useState('');
  const [idEdited, setIdEdited]   = useState(false);

  const canSubmit = title.trim().length > 0;
  const chosenParent = parentChoices?.[parentChoiceIndex];
  const isChild = parentRows.length > 0 || Boolean(chosenParent?.id);
  const headingText = isChild ? 'Add child row' : 'Add row';
  const submitText = isChild ? 'Add child' : 'Add row';
  const parentSummary = isChild
    ? `Add child of ${parentRows.map(rowTitle).join(', ')}`
    : null;

  const handleTitleChange = (v: string) => {
    setTitle(v);
    if (showAdvanced && !idEdited) setCustomId(titleToId(v));
  };

  const handleAdvancedToggle = () => {
    setShowAdvanced((v) => {
      if (!v && !idEdited) setCustomId(titleToId(title));
      return !v;
    });
  };

  const handleIdChange = (v: string) => {
    setCustomId(v.replace(/\s/g, '_'));
    setIdEdited(true);
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    onConfirm({
      id: customId.trim() || nanoid(),
      title: title.trim(),
      ...(chosenParent ? { parentId: chosenParent.id } : {}),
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
        aria-label={headingText}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">{headingText}</h2>
        {parentSummary && !parentChoices && <p className="dialog-context">{parentSummary}</p>}

        {parentChoices && parentChoices.length > 0 && (
          <label className="dialog-field">
            <span className="dialog-label">Add under</span>
            <select value={parentChoiceIndex} onChange={(e) => setParentChoiceIndex(Number(e.target.value))}>
              {parentChoices.map((choice, index) => (
                <option key={choice.id ?? '__top_level__'} value={index}>{choice.label}</option>
              ))}
            </select>
          </label>
        )}

        <label className="dialog-field">
          <span className="dialog-label">Full Name</span>
          <input
            autoFocus
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
            placeholder="e.g. My project"
          />
        </label>

        {similarRows.length > 0 && (
          <div className="dialog-similar-rows" role="status">
            <span className="dialog-similar-rows-title">
              {similarRows.some((similar) => similar.sameName) ? 'A row with this name already exists:' : 'Similar rows already exist:'}
            </span>
            <ul>
              {similarRows.map((similar) => (
                <li key={String(similar.row['id'] ?? similar.title)} className={similar.sameName ? 'same-name' : undefined}>
                  {similar.title}
                </li>
              ))}
            </ul>
          </div>
        )}

        <button
          type="button"
          className="dialog-advanced-toggle"
          onClick={handleAdvancedToggle}
        >
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>

        {showAdvanced && (
          <label className="dialog-field">
            <span className="dialog-label">
              Row ID
              <span className="dialog-hint"> — default: auto-generated</span>
            </span>
            <input
              value={customId}
              onChange={(e) => handleIdChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
              placeholder="auto-generated nanoid"
            />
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
            {submitText}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
