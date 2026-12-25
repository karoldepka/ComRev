// Flags, remarks (comments and notes) and what someone hid, kept up to date with the server's live events.

import type { ApiRemark } from '../types/table';
import type { EventKind, QueuedChange, RemarkData, ServerEvent } from './syncClient';

const DELETED: EventKind = 1;

/** By the cell each stands at ("<row>:<column>"): one that names several cells is at each of them. */
export type RemarksByCell = Record<string, ApiRemark[]>;

export function remarksByCell(remarks: readonly ApiRemark[]): RemarksByCell {
  return remarks.reduce<RemarksByCell>((byCell, remark) => withRemark(byCell, remark), {});
}

const cellsOf = (remark: ApiRemark) => [...new Set(remark.targets.map((target) => `${target.row_id}:${target.column_id}`))];

/** In the place it had at each of its cells, else after the others. */
function withRemark(byCell: RemarksByCell, remark: ApiRemark): RemarksByCell {
  const next = { ...byCell };
  for (const cell of cellsOf(remark)) {
    const there = next[cell] ?? [];
    const isKnown = there.some((other) => other.id === remark.id);
    next[cell] = isKnown ? there.map((other) => (other.id === remark.id ? remark : other)) : [...there, remark];
  }
  return next;
}

/** Without the remark at the cells it is no longer at (`stays`: those it is). */
function withoutRemark(byCell: RemarksByCell, id: string, stays: readonly string[]): RemarksByCell {
  const kept = Object.entries(byCell).map(([cell, remarks]) => (
    [cell, stays.includes(cell) ? remarks : remarks.filter((remark) => remark.id !== id)] as const));
  return Object.fromEntries(kept.filter(([, remarks]) => remarks.length > 0));
}

/** A remark as the server tells of it, as the app keeps it. */
export const remarkOfEvent = (data: RemarkData): ApiRemark => ({ ...data, resolved_at: data.resolved_at || null });

export function remarksAfter(byCell: RemarksByCell, { kind, data }: { kind: EventKind; data: RemarkData }): RemarksByCell {
  if (kind === DELETED) return withoutRemark(byCell, data.id, []);
  const remark = remarkOfEvent(data);
  return withRemark(withoutRemark(byCell, remark.id, cellsOf(remark)), remark);
}

/** The colour of each flagged cell, by its key. */
export function flagsAfter(flags: Record<string, string>, { kind, data }: { kind: EventKind; data: { key: string; color: string } }): Record<string, string> {
  const { [data.key]: _before, ...others } = flags;
  return kind === DELETED ? others : { ...others, [data.key]: data.color };
}

/** A list of ids (hidden columns, hidden rows) with one more or less. */
export function idsAfter(ids: readonly string[], kind: EventKind, id: string): string[] {
  const others = ids.filter((other) => other !== id);
  if (kind === DELETED) return others;
  return others.length < ids.length ? [...ids] : [...ids, id];
}

// ── Our own changes coming back ───────────────────────────────────────────────

/** What an event of these is about, e.g. "flag r1:due"; undefined: it is of another kind. */
function subjectOfEvent(event: ServerEvent): string | undefined {
  if ('flag' in event) return `flag ${event.flag.data.key}`;
  if ('remark' in event) return `remark ${event.remark.data.id}`;
  if ('hidden_row' in event) return `hidden row ${event.hidden_row.data.row_id}`;
  if ('hidden_col' in event) return `hidden column ${event.hidden_col.data.column_id}`;
  return undefined;
}

function subjectOfChange({ kind, data }: QueuedChange): string | undefined {
  switch (kind) {
    case 'upsert_flag':
    case 'delete_flag':
      return `flag ${data['key']}`;
    case 'upsert_remark':
    case 'delete_remark':
      return `remark ${data['id']}`;
    case 'add_hidden_row':
    case 'remove_hidden_row':
      return `hidden row ${data['row_id']}`;
    case 'add_hidden_col':
    case 'remove_hidden_col':
      return `hidden column ${data['column_id']}`;
    default:
      return undefined;
  }
}

/**
 * Whether this device changed the same flag, remark or hidden thing after what the event tells: that change waits to be
 * sent and will win, or the event is an earlier one of this tab (`isOwn`) coming back. `sent`: what went out just now.
 */
export function extraChangedSince(event: ServerEvent, isOwn: boolean, sent: readonly QueuedChange[], waiting: readonly QueuedChange[]): boolean {
  const subject = subjectOfEvent(event);
  if (!subject) return false;
  const isAnotherChange = (change: QueuedChange) => subjectOfChange(change) === subject && change.operation_id !== event.operation_id;
  return waiting.some(isAnotherChange) || (isOwn && sent.some(isAnotherChange));
}
