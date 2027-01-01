import { backendFetch, REST_BASE } from './apiBase';
import { columnOfConflictField, companionFieldName } from './cellConflict';
import { nodeMention, type FindNode, type NamedNode } from './nodeMentions';
import { principalLabel, TABLES_REGISTRY } from './sharing';
import { GOOGLE_SHEET_FIELD } from './googleSheet';
import { COLUMN_OPTION_WORDS, parseColumnOptionField, parseFrozenField } from './viewColumnOptions';
import { parseViewRuleField } from './viewRules';
import { plainText } from '../utils/richText';

/**
 * What a history covers: a whole table, one node (with everything done to it), one cell of a node, or (no
 * table) every table the reader can see. `who`: only that person's edits.
 */
export type HistoryScope = { tableId?: string; rowId?: string; columnId?: string; who?: string };

/** One edit, as the server logged it (operations_log) or will log it: who did what, when, to which items. */
export type HistoryEntry = {
  id: string;
  op: string;
  when: string;
  /** User id; null for edits made signed out or by the server itself. */
  who: string | null;
  who_email: string | null;
  /** The browser it was made in; null for the server's own edits and those logged before devices were recorded. */
  device_id?: string | null;
  table_id: string | null;
  row_id: string | null;
  column_id: string | null;
  /** Every node the edit touched (the edited node, a moved node, its old and new parent…). */
  node_ids: string[];
  payload: Record<string, unknown>;
  /** Made on this device and not on the server yet (from the device's queue, see `SyncClient.waitingHistory`). */
  waiting?: boolean;
};

export type HistoryPage = {
  /** Newest first. */
  entries: HistoryEntry[];
  /** The nodes the entries touch, by id. */
  nodes: Record<string, NamedNode>;
  /** Pass as `before` for the next (older) page; null: no older edits. */
  next_before: string | null;
};

/** Who reads a history: the signed-in user, or no one signed in. */
export type HistoryReader = { id: string; email?: string } | null;

/** An edit made here before the server told who made it: by the reader, if it was them. */
export function withOwnEmail(entry: HistoryEntry, reader: HistoryReader): HistoryEntry {
  if (entry.who_email || !reader || entry.who !== reader.id) return entry;
  return { ...entry, who_email: reader.email ?? null };
}

/** REST path of a history page. */
export function historyPath(scope: HistoryScope, before?: string): string {
  const params = new URLSearchParams();
  if (scope.tableId && scope.rowId) params.set('row_id', scope.rowId);
  if (scope.tableId && scope.rowId && scope.columnId) params.set('column_id', scope.columnId);
  if (scope.who) params.set('who', scope.who);
  if (before) params.set('before', before);
  return scope.tableId ? `/tables/${encodeURIComponent(scope.tableId)}/history?${params}` : `/history?${params}`;
}

/** The server answered, but not with the history (no access, a fault in it). */
export class HistoryRefused extends Error {}

/** A page of edits from the server, newest first. Throws HistoryRefused, or the network's error when unreachable. */
export async function fetchHistory(scope: HistoryScope, before?: string): Promise<HistoryPage> {
  const response = await backendFetch(`${REST_BASE}${historyPath(scope, before)}`);
  if (!response.ok) throw new HistoryRefused(`Could not read the history (${response.status}): ${await response.text()}`);
  return response.json() as Promise<HistoryPage>;
}

/** The pages of a history read so far, as one. */
export type LoadedHistory = {
  entries: HistoryEntry[];
  nodes: Record<string, NamedNode>;
  nextBefore: string | null;
  /** Some of it is what this device has kept, not the server's answer: edits made elsewhere may be missing. */
  fromDevice: boolean;
};

export const firstPage = (page: HistoryPage, fromDevice: boolean): LoadedHistory => (
  { entries: page.entries, nodes: page.nodes, nextBefore: page.next_before, fromDevice }
);

const idsOf = (entries: HistoryEntry[]) => new Set(entries.map((entry) => entry.id));

/**
 * The server's newest page read again, over what was loaded: older pages stay, unless so much happened meanwhile that
 * the new page does not reach them, or they are only what this device had (then only the new page: no gap may look
 * like a complete history).
 */
export function withNewestPage(previous: LoadedHistory | null, page: HistoryPage): LoadedHistory {
  const fresh = firstPage(page, false);
  const ids = idsOf(page.entries);
  if (!previous || previous.fromDevice || !previous.entries.some((entry) => ids.has(entry.id))) return fresh;
  const older = previous.entries.filter((entry) => !ids.has(entry.id));
  if (older.length === 0) return fresh;
  return { entries: [...page.entries, ...older], nodes: { ...previous.nodes, ...page.nodes }, nextBefore: previous.nextBefore, fromDevice: false };
}

export function withOlderPage(previous: LoadedHistory, page: HistoryPage, fromDevice: boolean): LoadedHistory {
  const ids = idsOf(previous.entries);
  return {
    entries: [...previous.entries, ...page.entries.filter((entry) => !ids.has(entry.id))],
    nodes: { ...previous.nodes, ...page.nodes },
    nextBefore: page.next_before,
    fromDevice: previous.fromDevice || fromDevice,
  };
}

/** The loaded edits and those waiting on this device, newest first; one that is in both is the server's. */
export function withWaiting(entries: HistoryEntry[], waiting: HistoryEntry[]): HistoryEntry[] {
  const ids = idsOf(entries);
  const missing = waiting.filter((entry) => !ids.has(entry.id));
  if (missing.length === 0) return entries;
  return [...missing, ...entries].sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
}

/** The nodes the edits touch, by id: as the server named them, else as this page knows them (made here lately). */
export function nodesOf(
  entries: HistoryEntry[],
  known: Record<string, NamedNode>,
  localNode: FindNode,
): Record<string, NamedNode> {
  const nodes = { ...known };
  for (const id of entries.flatMap((entry) => entry.node_ids)) {
    const local = nodes[id] ? undefined : localNode(id);
    if (local) nodes[id] = local;
  }
  return nodes;
}

const VALUE_CHARS = 80;

/** A cell value in words, short (lists of nodes as mentions of them). */
export function valueText(value: unknown, nodes: Record<string, NamedNode>): string {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'empty';
    return value.map((item) => (nodes[String(item)] ? nodeMention(String(item)) : valueText(item, nodes))).join(', ');
  }
  const text = typeof value === 'string' ? plainText(value).trim() : JSON.stringify(value);
  const short = text.length > VALUE_CHARS ? `${text.slice(0, VALUE_CHARS - 1)}…` : text;
  return `“${short}”`;
}

type Words = { node: (id: unknown) => string; column: (id: unknown) => string; value: (value: unknown) => string };

/** Fields every node has, in words (other columns are named by the table). */
const FIELD_WORDS: Record<string, string> = { full_name: 'the name', parent_child: 'the children', classes: 'the classes' };

const RELATION_WORDS: Record<string, { add: string; remove: string }> = {
  parent_child: { add: 'under', remove: 'from under' },
  classes: { add: 'to the classes of', remove: 'from the classes of' },
};

function describeRelation(op: string, p: Record<string, unknown>, words: Words): string {
  const field = String(p.field_id ?? '');
  const relation = RELATION_WORDS[field] ?? { add: `to ${words.column(field)} of`, remove: `from ${words.column(field)} of` };
  const items = Array.isArray(p.item_ids) ? p.item_ids.map(words.node).join(', ') : words.node(p.item_id);
  switch (op) {
    case 'many_to_many.move':
      return p.from_row_id ? `Moved ${words.node(p.item_id)} from under ${words.node(p.from_row_id)} to under ${words.node(p.to_row_id)}`
        : `Moved ${words.node(p.item_id)} under ${words.node(p.to_row_id)}`;
    case 'many_to_many.remove':
    case 'many_to_many.remove_item':
      return `Removed ${items} ${relation.remove} ${words.node(p.row_id)}`;
    case 'many_to_many.set':
      return `Set ${words.column(field)} of ${words.node(p.row_id)} to ${items || 'nothing'}`;
    default:
      return `Put ${items} ${relation.add} ${words.node(p.row_id)}`;
  }
}

/** A setting a table keeps for one of its columns or rows, in words; undefined: another cell of the table. */
function describeViewSetting(field: string, p: Record<string, unknown>, words: Words): string | undefined {
  const frozen = parseFrozenField(field);
  if (frozen) return `${p.value ? 'Froze' : 'Unfroze'} the column ${words.column(frozen)} of ${words.node(p.row_id)}`;
  const option = parseColumnOptionField(field);
  if (option) return `${p.value ? 'Set' : 'Removed'} ${COLUMN_OPTION_WORDS[option.key]} of the column ${words.column(option.columnId)} of ${words.node(p.row_id)}`;
  if (field === GOOGLE_SHEET_FIELD) return p.value ? `Linked ${words.node(p.row_id)} to a Google Sheet` : `Unlinked ${words.node(p.row_id)} from its Google Sheet`;
  const rule = parseViewRuleField(field);
  if (!rule) return undefined;
  const target = rule.scope === 'row' ? words.node(rule.targetId) : `the column ${words.column(rule.targetId)}`;
  return `${p.value ? 'Set' : 'Removed'} the validation rule of ${target} of ${words.node(p.row_id)}`;
}

/**
 * One edit in plain words; nodes are mentions (see nodeMentions.ts), shown as links with their names.
 * `columnTitle` names a column by id.
 */
export function describeEdit(entry: HistoryEntry, nodes: Record<string, NamedNode>, columnTitle: (columnId: string) => string): string {
  const p = entry.payload ?? {};
  const words: Words = {
    node: (id) => (id ? nodeMention(String(id)) : 'the top level'),
    column: (id) => companionFieldName(String(id), columnTitle) ?? FIELD_WORDS[String(id)] ?? columnTitle(String(id)),
    value: (value) => valueText(value, nodes),
  };
  switch (entry.op) {
    case 'row.patch':
      if (p.table_id === TABLES_REGISTRY) {
        const setting = describeViewSetting(String(p.col_id), p, words);
        if (setting) return setting;
      }
      if (columnOfConflictField(String(p.col_id))) return `${p.value ? 'Reopened' : 'Settled'} ${words.column(p.col_id)} of ${words.node(p.row_id)}`;
      return p.col_id === 'full_name' ? `Renamed ${words.node(p.row_id)} to ${words.value(p.value)}`
        : `Set ${words.column(p.col_id)} of ${words.node(p.row_id)} to ${words.value(p.value)}`;
    case 'matrix_cell.set':
      return `Set ${words.column(p.col_id)} of ${words.node(p.row_id)} to ${words.value(p.value)}`;
    case 'row.create':
      return `Created ${p.title ? words.value(p.title) : 'a node'}${p.parent_id ? ` under ${words.node(p.parent_id)}` : ''}`;
    case 'row.delete':
      return `Deleted ${words.node(p.row_id)}`;
    case 'row.restore':
      return `Restored ${words.node(p.row_id)}`;
    case 'row.place':
      return `Reordered ${words.node(p.row_id)}`;
    case 'node_grant.set':
      return p.level ? `Shared ${words.node(p.row_id)} with ${principalLabel(String(p.principal ?? ''))} (${p.level})`
        : `Stopped sharing ${words.node(p.row_id)} with ${principalLabel(String(p.principal ?? ''))}`;
    case 'remark.upsert':
      return `Wrote a ${p.kind === 'comment' ? 'comment' : 'note'}: ${words.value(p.body)}`;
    case 'remark.delete':
      return 'Deleted a note or comment';
    case 'rows.batch_upsert':
      return `Imported ${typeof p.row_count === 'number' ? p.row_count : 'some'} nodes`;
    case 'table.create':
      return `Created the table ${words.value(p.title)}`;
    case 'table.patch':
      return `Changed the table's details`;
    case 'custom_column.upsert':
      return `Changed the column ${words.value(p.title ?? columnTitle(String(p.id ?? '')))}`;
    case 'custom_column.set_title':
      return `Renamed a column to ${words.value(p.title)}`;
    case 'custom_column.delete':
      return 'Deleted a column';
    case 'custom_column.freeze':
      return `${p.is_frozen ? 'Froze' : 'Unfroze'} the column ${words.column(p.column_id)}`;
    default:
      if (entry.op.startsWith('many_to_many.')) return describeRelation(entry.op, p, words);
      return entry.op.replace(/[._]/g, ' ');
  }
}

/** Who made an edit, in words: signed out, the device it was made on. Edits logged before that was recorded have neither. */
export function editorLabel(entry: HistoryEntry): string {
  if (entry.who_email) return entry.who_email;
  if (entry.who) return 'A person (no email known)';
  return entry.device_id ? `Signed out, device ${entry.device_id.slice(0, 4)}` : 'Author not recorded';
}
