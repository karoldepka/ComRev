'use client';

import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { useOnline } from '../../hooks/useOnline';
import { useSheetStatus } from '../../hooks/useSheetStatus';
import { areSameColumns, sheetAddress, sheetStatusText, spreadsheetIdOf, type SheetStatus } from '../../services/googleSheet';
import type { GoogleSheetLink } from '../../types/table';
import logger from '../../utils/logger';
import { LoadingLabel } from '../Spinner';
import DialogCloseButton from '../ui/DialogCloseButton';
import type { Column } from './columns';

type Props = {
  tableId: string;
  tableTitle: string;
  /** undefined: the table is in no sheet. */
  link: GoogleSheetLink | undefined;
  /** All columns of the table, and which are hidden on this device: those the sheet does without. */
  columns: Column[];
  hiddenColumnIds: string[];
  onChange: (link: GoogleSheetLink | null) => void;
  onClose: () => void;
  /** Focus back to the table: the menu item that opened the dialog is gone by now. */
  restoreFocus: () => void;
};

/** Keeps the table in a Google Sheet, one way: links it, tells how it stands, and unlinks it. */
export default function GoogleSheetDialog({ tableId, tableTitle, link, columns, hiddenColumnIds, onChange, onClose, restoreFocus }: Props) {
  const { read, error, writeNow } = useSheetStatus(tableId);
  const online = useOnline();
  const hiddenHere = columns.filter((column) => hiddenColumnIds.includes(column.id)).map((column) => column.id);
  const account = read === undefined || read === 'tooOld' ? null : read.account;
  const unavailable = read === 'tooOld' ? 'This server can not write Google Sheets yet: it has to be updated first.'
    : read && !read.account ? 'This server has no Google account yet, so it can not write sheets. Whoever runs it can set one up: docs/google-sheets.md says how.'
      : null;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop">
          <Dialog.Content
            className="dialog google-sheet-dialog"
            onKeyDown={(e) => e.stopPropagation()}
            onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
          >
            <Dialog.Close asChild><DialogCloseButton /></Dialog.Close>
            <Dialog.Title className="dialog-title">Google Sheet of “{tableTitle}”</Dialog.Title>
            <Dialog.Description className="dialog-context">
              What changes here shows in the sheet a few seconds later, in a tab of its own. What is typed into that tab is
              written over and never comes back here; the sheet’s other tabs are not touched.
            </Dialog.Description>
            {unavailable && <p className="google-sheet-problem" role="status">{unavailable}</p>}
            {!link && !unavailable && (
              <LinkForm account={account} isAsking={read === undefined && !error} problem={error} leftOut={namesOf(hiddenHere, columns)} onLink={(spreadsheetId, withNotes) => onChange({ spreadsheet_id: spreadsheetId, left_out_column_ids: hiddenHere, with_notes: withNotes })} />
            )}
            {link && (
              <Linked
                link={link}
                status={read === undefined || read === 'tooOld' ? null : read.status}
                statusText={unavailable ? null : error && online ? `How it stands could not be read: ${error}` : sheetStatusText(read === 'tooOld' ? null : read?.status ?? null, online)}
                columns={columns}
                hiddenHere={hiddenHere}
                mayWriteNow={online && account !== null}
                onWriteNow={writeNow}
                onChange={onChange}
              />
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Columns by name; one that is gone is not named. */
const namesOf = (columnIds: readonly string[], columns: Column[]): string[] =>
  columns.filter((column) => columnIds.includes(column.id)).map((column) => (column.attributeLabel ? `${column.attributeLabel}: ${column.label}` : column.label));

function LeftOut({ names, why }: { names: string[]; why: string }) {
  if (names.length === 0) return null;
  return <p className="dialog-hint">Not in the sheet, {why}: {names.join(', ')}.</p>;
}

/** Off unless asked for: a sheet may be shared with people who do not see the table. */
function WithNotes({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="dialog-field">
      <label className="dialog-check-row">
        <input type="checkbox" checked={checked} aria-describedby="google-sheet-notes-hint" onChange={(event) => onChange(event.target.checked)} />
        Also the notes and comments, as notes on the sheet’s cells
      </label>
      <p id="google-sheet-notes-hint" className="dialog-hint">
        Whoever can open the sheet can read them. Private ones and resolved comments are never in it.
      </p>
    </div>
  );
}

/** Two steps: share the sheet with the server's account, then say which sheet. */
function LinkForm({ account, isAsking, problem, leftOut, onLink }: {
  account: string | null;
  isAsking: boolean;
  problem: string | null;
  leftOut: string[];
  onLink: (spreadsheetId: string, withNotes: boolean) => void;
}) {
  const [address, setAddress] = useState('');
  const [withNotes, setWithNotes] = useState(false);
  const spreadsheetId = spreadsheetIdOf(address);
  const isWrong = address.trim() !== '' && !spreadsheetId;
  return (
    <form className="dialog-fields" onSubmit={(event) => { event.preventDefault(); if (spreadsheetId) onLink(spreadsheetId, withNotes); }}>
      <div className="dialog-field">
        <span className="dialog-label">1. In the Google Sheet, press Share and add this email as an Editor</span>
        {account && <AccountEmail email={account} />}
        {isAsking && <LoadingLabel label="Asking the server for its email…" />}
        {problem && <span className="dialog-error" role="status">The server’s email could not be read: {problem}</span>}
      </div>
      <label className="dialog-field">
        <span className="dialog-label">2. Paste the address of the sheet</span>
        <input
          type="text"
          inputMode="url"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="https://docs.google.com/spreadsheets/d/…"
          value={address}
          aria-invalid={isWrong}
          aria-describedby={isWrong ? 'google-sheet-address-problem' : undefined}
          onChange={(event) => setAddress(event.target.value)}
        />
        {isWrong && <span id="google-sheet-address-problem" className="dialog-error">This is not the address of a Google Sheet (copy it from the browser’s address bar)</span>}
      </label>
      <WithNotes checked={withNotes} onChange={setWithNotes} />
      <LeftOut names={leftOut} why="as they are hidden here now" />
      <div className="dialog-actions">
        <button type="submit" className="dialog-btn-primary" disabled={!spreadsheetId}>Keep it in this sheet</button>
      </div>
    </form>
  );
}

function AccountEmail({ email }: { email: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(email);
      toast.success('Email copied', { id: 'google-sheet-email' });
    } catch (error) {
      logger.warn({ error: String(error) }, 'google sheet: could not copy the email');
      toast.error('Could not copy the email: select it and copy it by hand', { id: 'google-sheet-email' });
    }
  };
  return (
    <span className="google-sheet-account">
      <code>{email}</code>
      <button type="button" className="dialog-btn-secondary" onClick={() => void copy()}>Copy</button>
    </span>
  );
}

function Linked({ link, status, statusText, columns, hiddenHere, mayWriteNow, onWriteNow, onChange }: {
  link: GoogleSheetLink;
  status: SheetStatus | null;
  /** null: the server can not write it at all (said above). */
  statusText: string | null;
  columns: Column[];
  hiddenHere: string[];
  mayWriteNow: boolean;
  onWriteNow: () => void;
  onChange: (link: GoogleSheetLink | null) => void;
}) {
  const leftOut = link.left_out_column_ids ?? [];
  const isBusy = status?.state === 'writing';
  return (
    <>
      {statusText && <p className={status?.state === 'failed' ? 'google-sheet-problem' : 'google-sheet-status'} role="status" data-state={status?.state ?? 'unknown'}>{statusText}</p>}
      <a className="google-sheet-open" href={status?.address ?? sheetAddress(link.spreadsheet_id)} target="_blank" rel="noopener noreferrer">Open the sheet</a>
      <WithNotes checked={link.with_notes ?? false} onChange={(withNotes) => onChange({ ...link, with_notes: withNotes })} />
      <LeftOut names={namesOf(leftOut, columns)} why="as they were hidden when it was set up" />
      <LeftOut names={status?.left_out ?? []} why="as only the app can calculate them" />
      {!areSameColumns(leftOut.filter((id) => columns.some((column) => column.id === id)), hiddenHere) && (
        <button type="button" className="dialog-btn-secondary google-sheet-columns" onClick={() => onChange({ ...link, left_out_column_ids: hiddenHere })}>
          Use the columns shown here now
        </button>
      )}
      <div className="dialog-actions">
        <button type="button" className="dialog-btn-secondary" title="The sheet stays as it is" onClick={() => onChange(null)}>Stop syncing</button>
        <button type="button" className="dialog-btn-primary" disabled={!mayWriteNow || isBusy} onClick={onWriteNow}>Sync now</button>
      </div>
    </>
  );
}
