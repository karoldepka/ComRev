'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { FindOptions } from './findReplace';
import type { FindRequest, FindScope, FindSummary } from './useFindReplace';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** More than one cell is selected: the search can be limited to them. */
  hasSelection: boolean;
  summarize: (request: FindRequest) => FindSummary;
  onFindNext: (request: FindRequest) => void;
  onReplace: (request: FindRequest) => void;
  onReplaceAll: (request: FindRequest) => void;
};

function summaryText(summary: FindSummary): string {
  if (!summary) return '';
  if ('error' in summary) return `Not a valid regular expression: ${summary.error}`;
  if (summary.matches === 0) return 'No matches';
  const matches = summary.matches === 1 ? '1 match' : `${summary.matches} matches`;
  return `${matches} in ${summary.cells === 1 ? '1 cell' : `${summary.cells} cells`}`;
}

/**
 * Find and replace (Ctrl+H), as in Google Sheets and Docs. A panel beside the table, not over it: Find next
 * moves the cursor to the next matching cell, so the match is seen in place.
 */
export default function FindReplaceDialog({ open, onOpenChange, hasSelection, summarize, onFindNext, onReplace, onReplaceAll }: Props) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeCell: false, regex: false });
  const [scope, setScope] = useState<FindScope>(hasSelection ? 'selection' : 'view');
  const request: FindRequest = { query, replacement, options, scope };
  // Counted again on each change: the table's cells are in memory, so this is quick.
  const summary = useMemo(() => summarize(request), [query, replacement, options, scope, summarize]); // eslint-disable-line react-hooks/exhaustive-deps
  const valid = Boolean(summary && !('error' in summary) && summary.matches > 0);
  const option = (key: keyof FindOptions, label: string) => (
    <label className="find-replace-option">
      <input type="checkbox" checked={options[key]} onChange={(e) => setOptions((prev) => ({ ...prev, [key]: e.target.checked }))} /> {label}
    </label>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Dialog.Portal>
        <Dialog.Content
          className="dialog find-replace-dialog"
          onKeyDown={(e) => e.stopPropagation()}
          onInteractOutside={(e) => e.preventDefault()}
          // Escape clears what is typed first, then closes.
          onEscapeKeyDown={(e) => { if (query) { e.preventDefault(); setQuery(''); } }}
        >
          <Dialog.Close asChild><DialogCloseButton /></Dialog.Close>
          <Dialog.Title className="dialog-title">Find and replace</Dialog.Title>
          <Dialog.Description className="dialog-context">In the cells shown (names and values); formatting and images are kept.</Dialog.Description>
          <label className="dialog-field">
            <span className="dialog-label">Find</span>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (valid) onFindNext(request); } }}
              placeholder="Text to find"
            />
          </label>
          <label className="dialog-field">
            <span className="dialog-label">Replace with</span>
            <input
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (valid) onReplace(request); } }}
              placeholder="Empty: remove what is found"
            />
          </label>
          <div className="find-replace-options">
            {option('matchCase', 'Match case')}
            {option('wholeCell', 'Match entire cell')}
            {option('regex', 'Regular expression')}
          </div>
          {hasSelection && (
            <div className="export-scope" role="radiogroup" aria-label="Where to look">
              <label><input type="radio" checked={scope === 'selection'} onChange={() => setScope('selection')} /> Selected cells</label>
              <label><input type="radio" checked={scope === 'view'} onChange={() => setScope('view')} /> All shown cells</label>
            </div>
          )}
          <p className="find-replace-summary" aria-live="polite">{summaryText(summary)}</p>
          <div className="dialog-actions">
            <button type="button" className="dialog-btn-secondary" disabled={!valid} onClick={() => onFindNext(request)}>Find next</button>
            <button type="button" className="dialog-btn-secondary" disabled={!valid} onClick={() => onReplace(request)}>Replace</button>
            <button type="button" className="dialog-btn-primary" disabled={!valid} onClick={() => onReplaceAll(request)}>Replace all</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
