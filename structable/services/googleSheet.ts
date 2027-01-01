// A table kept in a Google Sheet, one way (docs/google-sheets.md): which sheet is a setting of the table, queued like
// any other change; the server writes the sheet, and tells how that goes.

import type { GoogleSheetLink } from '../types/table';
import { timeAgo } from '../utils/timeAgo';
import { backendFetch, REST_BASE } from './apiBase';

/** The table's setting (a cell of its row in the list of tables). */
export const GOOGLE_SHEET_FIELD = 'google_sheet';

/** The setting as it is stored; undefined: in no sheet. */
export function sheetLinkOf(value: unknown): GoogleSheetLink | undefined {
  const link = value as GoogleSheetLink | null | undefined;
  return typeof link?.spreadsheet_id === 'string' ? link : undefined;
}

/** A sheet's address, whichever of its tabs and accounts it was copied from; not that of a page published from it (/d/e/…). */
const SHEET_ADDRESS = /^(?:https?:\/\/)?docs\.google\.com\/(?:a\/[^/]+\/)?spreadsheets\/(?:u\/\d+\/)?d\/(?!e\/)([\w-]{20,200})(?:[/?#]|$)/i;
const SHEET_ID = /^[\w-]{20,200}$/;

/** The id in a sheet's address (or an id by itself); undefined: it is no sheet's. */
export function spreadsheetIdOf(text: string): string | undefined {
  const typed = text.trim();
  return SHEET_ADDRESS.exec(typed)?.[1] ?? (SHEET_ID.test(typed) ? typed : undefined);
}

export const sheetAddress = (spreadsheetId: string): string => `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

/** How a table in a sheet stands, as the server tells it (backend_rs/src/google_sheets.rs SheetStatus). */
export type SheetStatus = {
  state: 'waiting' | 'writing' | 'up_to_date' | 'failed';
  when_written: string | null;
  row_count: number | null;
  /** Opens the table's tab. */
  address: string | null;
  /** Calculated columns, by name: only the app works them out. */
  left_out: string[];
  problem: string | null;
  when_tried_again: string | null;
};

export type SheetAnswer = {
  /** The email to share a sheet with; null: the server has no Google account, so it writes no sheets. */
  account: string | null;
  /** null: the server has not heard of a sheet for this table. */
  status: SheetStatus | null;
};

/** `tooOld`: the server does not know of Google Sheets yet. */
export type SheetRead = SheetAnswer | 'tooOld';

async function askAbout(tableId: string, method: 'GET' | 'POST'): Promise<SheetRead> {
  const response = await backendFetch(`${REST_BASE}/tables/${encodeURIComponent(tableId)}/google-sheet`, { method });
  if (response.status === 404 || response.status === 405) return 'tooOld';
  if (!response.ok) throw new Error((await response.text()) || `the server answered ${response.status}`);
  return response.json() as Promise<SheetAnswer>;
}

export const readSheetStatus = (tableId: string): Promise<SheetRead> => askAbout(tableId, 'GET');
/** Writes the sheet now, without waiting for a change or for the next try. */
export const writeSheetNow = (tableId: string): Promise<SheetRead> => askAbout(tableId, 'POST');

const MINUTE_MS = 60_000;

function fromNow(when: string | null, now: number): string {
  const minutes = Math.round((Date.parse(when ?? '') - now) / MINUTE_MS);
  return minutes >= 1 ? `in ${minutes} min` : 'in a moment';
}

/** How it stands, in a sentence. null: the server has not heard of the sheet yet (`online`: it is about to). */
export function sheetStatusText(status: SheetStatus | null, online: boolean, now = Date.now()): string {
  if (!online) return 'Offline: the sheet gets your changes once you are online again.';
  if (!status) return 'Waiting for the server…';
  const before = status.when_written ? ` Last up to date ${timeAgo(Date.parse(status.when_written), now)}.` : '';
  const rows = `${status.row_count ?? 0} ${status.row_count === 1 ? 'row' : 'rows'}`;
  switch (status.state) {
    case 'waiting': return `There are changes to write, in a few seconds.${before}`;
    case 'writing': return 'Writing the sheet…';
    case 'up_to_date': return `Up to date: ${rows}, written ${timeAgo(Date.parse(status.when_written ?? ''), now)}.`;
    case 'failed': return `Not written: ${status.problem ?? 'for an unknown reason'}. Tried again ${fromNow(status.when_tried_again, now)}.${before}`;
  }
}

/** The same ids, in any order. */
export const areSameColumns = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id) => b.includes(id));
