import type { RejectedChange, SyncClient } from './syncClient';
import type { DataRow } from '../types/table';
import { CLASSES_TABLE_ID, CLASS_ICON_COLUMN_ID } from './hardcodedClasses';
import { cachedAllRows, childIdsOf, fetchAllRows, peekAllRows, PARENT_CHILD_FIELD } from './rowTree';
import { newId } from '../utils/ids';
import logger from '../utils/logger';

/**
 * Whiteboards on the same data model as tables: a board is a node of class Board; what is drawn on it are its
 * children, nodes of class Board item (a shape's text is the node's name). Where an item sits is in plain cells
 * (moving it changes two of them), how it looks in one JSON text cell. So a board opens as a tree table too
 * (`/t/board/<board>`), and its items are nodes like any other: searchable, commentable, linkable.
 */
export const BOARD_CLASS_ID = 'board';
export const BOARD_ITEM_CLASS_ID = 'board_item';

/** Address of a board's whiteboard (the same board as a table: /t/board/<board>). */
export const boardHref = (boardId: string): string => `/b/${encodeURIComponent(boardId)}`;

/** The cells of a board item. */
export const BOARD_FIELDS = {
  x: 'board_x',
  y: 'board_y',
  width: 'board_width',
  height: 'board_height',
  /** How it looks, as JSON text (kind, colours, points…): one cell, not a column per detail. */
  look: 'board_look',
  /** A node shown on the board as a card (its id), or a table shown whole (its id, in `table`). */
  node: 'board_node',
  table: 'board_table',
} as const;

export type BoardItem = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  look: Record<string, unknown>;
  nodeId: string | null;
  tableId: string | null;
};

/** The fields of a board item that can change, each a cell. */
export type BoardItemFields = Omit<BoardItem, 'id'>;

const FIELD_COLUMNS: { [K in keyof BoardItemFields]: string } = {
  name: 'full_name',
  x: BOARD_FIELDS.x,
  y: BOARD_FIELDS.y,
  width: BOARD_FIELDS.width,
  height: BOARD_FIELDS.height,
  look: BOARD_FIELDS.look,
  nodeId: BOARD_FIELDS.node,
  tableId: BOARD_FIELDS.table,
};

const COLUMNS: { id: string; title: string; types: string[]; dataTypes: string[] }[] = [
  { id: BOARD_FIELDS.x, title: 'Board X', types: ['numeric'], dataTypes: ['numeric'] },
  { id: BOARD_FIELDS.y, title: 'Board Y', types: ['numeric'], dataTypes: ['numeric'] },
  { id: BOARD_FIELDS.width, title: 'Board Width', types: ['numeric'], dataTypes: ['numeric'] },
  { id: BOARD_FIELDS.height, title: 'Board Height', types: ['numeric'], dataTypes: ['numeric'] },
  { id: BOARD_FIELDS.look, title: 'Board Look', types: ['text'], dataTypes: ['text'] },
  { id: BOARD_FIELDS.node, title: 'Board Node', types: ['text'], dataTypes: ['text'] },
  { id: BOARD_FIELDS.table, title: 'Board Table', types: ['text'], dataTypes: ['text'] },
];

/** A board column's name in words ("Board Look"), for what speaks of changes; undefined for other columns. */
export const boardColumnTitle = (columnId: string): string | undefined => COLUMNS.find((column) => column.id === columnId)?.title;

let classesReady: Promise<void> | null = null;

/** The board item columns there are already (the server's list, else this device's copy; none known: none). */
async function existingColumnIds(api: SyncClient): Promise<Set<string>> {
  const columns = await api.fetchCustomColumns(BOARD_ITEM_CLASS_ID)
    .catch(async () => (await api.cachedCustomColumns(BOARD_ITEM_CLASS_ID)) ?? []);
  return new Set(columns.map((column) => column.id));
}

/**
 * The Board and Board item classes, their tables and columns, made once (queued, so offline too); later page loads
 * find them and queue nothing. Boards and items never wait for this: a cell is kept before its column is described.
 */
export function ensureBoardClasses(api: SyncClient): Promise<void> {
  classesReady ??= (async () => {
    const started = performance.now();
    const existing = await existingColumnIds(api);
    const missing = COLUMNS.filter((column) => !existing.has(column.id));
    if (missing.length === 0) return;
    await api.createRowClass(CLASSES_TABLE_ID, BOARD_CLASS_ID, 'Board', '#f97316');
    await api.createRowClass(CLASSES_TABLE_ID, BOARD_ITEM_CLASS_ID, 'Board item', '#0ea5e9');
    await api.upsertCellValue(BOARD_CLASS_ID, CLASS_ICON_COLUMN_ID, '🧩', CLASSES_TABLE_ID);
    await api.upsertCellValue(BOARD_ITEM_CLASS_ID, CLASS_ICON_COLUMN_ID, '🔷', CLASSES_TABLE_ID);
    await api.createTable({ id: BOARD_CLASS_ID, title: 'Boards', tagline: 'Whiteboards: what is drawn on one is its nodes' });
    await api.createTable({ id: BOARD_ITEM_CLASS_ID, title: 'Board items', tagline: 'Shapes, notes and placed nodes of the boards' });
    // A board's children are its items: the Boards table lists them under it.
    await api.setViewChildClasses(BOARD_CLASS_ID, [BOARD_ITEM_CLASS_ID]);
    for (const column of missing) {
      const after = COLUMNS[COLUMNS.indexOf(column) - 1]?.id ?? 'full_name';
      await api.createCustomColumn(BOARD_ITEM_CLASS_ID, { title: column.title, types: column.types, data_types: column.dataTypes, position_after: after }, column.id);
    }
    logger.info({ missing: missing.length, ms: Math.round(performance.now() - started) }, 'boards: classes, tables and missing columns queued');
  })().catch((error: unknown) => {
    classesReady = null;
    throw error;
  });
  return classesReady;
}

const numberOf = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0);
const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function lookOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch (error) {
    logger.warn({ error: String(error) }, 'boards: an item’s look is not JSON; drawn plain');
    return {};
  }
}

export function boardItemOfRow(row: DataRow): BoardItem {
  return {
    id: String(row['id'] ?? ''),
    name: textOf(row['full_name']) ?? '',
    x: numberOf(row[BOARD_FIELDS.x]),
    y: numberOf(row[BOARD_FIELDS.y]),
    width: numberOf(row[BOARD_FIELDS.width]),
    height: numberOf(row[BOARD_FIELDS.height]),
    look: lookOf(row[BOARD_FIELDS.look]),
    nodeId: textOf(row[BOARD_FIELDS.node]),
    tableId: textOf(row[BOARD_FIELDS.table]),
  };
}

/** A field as its cell stores it (the look as JSON text, numbers rounded to a pixel). */
function cellValue<K extends keyof BoardItemFields>(field: K, value: BoardItemFields[K]): unknown {
  if (field === 'look') return JSON.stringify(value);
  if (typeof value === 'number') return Math.round(value);
  return value;
}

/** `storedAt`: when each item was last stored (server clock, ms), where known. */
export type Board = { board: DataRow | null; items: BoardItem[]; storedAt: Map<string, number> };

/** A board and its items, in their order, from the rows of the Boards table. */
export function boardOfRows(rows: DataRow[], boardId: string): Board {
  const byId = new Map(rows.map((row) => [String(row['id'] ?? ''), row]));
  const board = byId.get(boardId) ?? null;
  const itemRows = childIdsOf(board ?? undefined)
    .map((id) => byId.get(id))
    .filter((row): row is DataRow => Boolean(row) && !row!['when_deleted']);
  return { board, items: itemRows.map(boardItemOfRow), storedAt: storedTimes(itemRows) };
}

/** When each row was last stored (its `when_last_modified`), where it says. */
function storedTimes(rows: readonly DataRow[]): Map<string, number> {
  return new Map(rows.flatMap((row) => {
    const storedAt = Date.parse(String(row['when_last_modified'] ?? ''));
    return Number.isNaN(storedAt) ? [] : [[String(row['id'] ?? ''), storedAt] as const];
  }));
}

/** Where a board's nodes are: the boards, and the items on them (each of its own class, so in its own table). */
const BOARD_TABLES = [BOARD_CLASS_ID, BOARD_ITEM_CLASS_ID] as const;

/** A board from the rows of its tables; undefined while the boards themselves are not there. */
function boardOfTables(tables: readonly (DataRow[] | undefined)[], boardId: string): Board | undefined {
  const [boards, ...rest] = tables;
  return boards && boardOfRows([...boards, ...rest.flatMap((rows) => rows ?? [])], boardId);
}

/** The board as this tab has it now (RAM), else undefined. */
export function peekBoard(api: SyncClient, boardId: string): Board | undefined {
  return boardOfTables(BOARD_TABLES.map((tableId) => peekAllRows(api, tableId)), boardId);
}

/** The board as this device keeps it (IndexedDB), for a fresh page load; undefined when it has no copy. */
export async function cachedBoard(api: SyncClient, boardId: string): Promise<Board | undefined> {
  return boardOfTables(await Promise.all(BOARD_TABLES.map((tableId) => cachedAllRows(api, tableId))), boardId);
}

/** The board from the server (with the changes not sent yet). */
export async function fetchBoard(api: SyncClient, boardId: string): Promise<Board> {
  const tables = await Promise.all(BOARD_TABLES.map((tableId) => fetchAllRows(api, tableId)));
  return boardOfTables(tables, boardId) ?? { board: null, items: [], storedAt: new Map() };
}

/** A new board (a node of class Board, at the top of the Boards table); its id. */
export function createBoard(api: SyncClient, name: string): string {
  const id = newId();
  const now = new Date().toISOString();
  api.createRow(BOARD_CLASS_ID, id, { full_name: name, classes: [BOARD_CLASS_ID], when_created: now, when_last_modified: now })
    .catch((error: unknown) => logger.error({ error: String(error), id }, 'boards: could not queue the new board'));
  void ensureBoardClasses(api).catch((error: unknown) => logger.error({ error: String(error) }, 'boards: could not set up the classes'));
  return id;
}

/** Whether this device still has the board's creation to send (then the server lacking it is no loss). */
const creationQueued = (api: SyncClient, boardId: string): boolean =>
  api.getQueueSummary().some((change) => change.kind === 'create_row' && change.data['id'] === boardId);

/**
 * A board the server lacks, though not waiting to be sent from here (its creation was lost, e.g. by an early
 * version of boards): made again, and the changes refused for lack of it (its items' placement) sent again after
 * it. Nothing drawn on it is lost. True when it was healed.
 */
export async function healMissingBoard(api: SyncClient, boardId: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(boardId) || creationQueued(api, boardId)) return false;
  const now = new Date().toISOString();
  await api.createRow(BOARD_CLASS_ID, boardId, { full_name: 'Recovered board', classes: [BOARD_CLASS_ID], when_created: now, when_last_modified: now });
  const refused = api.rejected$.value.filter((change) => change.data['row_id'] === boardId);
  for (const change of refused) await api.retryRejected(change.id);
  logger.warn({ boardId, retried: refused.length }, 'boards: the server lacked this board; made it again and sent its refused changes again');
  return true;
}

/** The server's refusal of a change to a node it does not have. */
const MISSING_NODE = /does not exist/i;

/**
 * Wherever the app is open, not only on the board's page: a refused placement under a board the server lacks
 * makes the board again (healMissingBoard), so its items land on it and the refusal goes away by itself.
 */
export function recoverMissingBoards(api: SyncClient): () => void {
  const tried = new Set<string>();
  const retried = new Set<string>();
  const isBoardPlacement = (change: RejectedChange) =>
    change.kind === 'place_relation_item' && change.data['table_id'] === BOARD_CLASS_ID && MISSING_NODE.test(change.reason);
  // Once the board is there (made here, in another tab or on another device), what was refused for lack of it
  // goes out again: once each, so a board still missing does not make them go round and round.
  const retryRefusedUnder = (boardId: string) => {
    for (const change of api.rejected$.value) {
      if (!isBoardPlacement(change) || change.data['row_id'] !== boardId || retried.has(change.target)) continue;
      retried.add(change.target);
      api.retryRejected(change.id).catch((error: unknown) => logger.error({ error: String(error), boardId }, 'boards: could not send a refused placement again'));
    }
  };
  const refusals = api.rejected$.subscribe((refused) => {
    for (const change of refused) {
      const boardId = String(change.data['row_id'] ?? '');
      if (!isBoardPlacement(change) || tried.has(boardId)) continue;
      tried.add(boardId);
      healMissingBoard(api, boardId).catch((error: unknown) => {
        tried.delete(boardId);
        logger.error({ error: String(error), boardId }, 'boards: could not make a missing board again; its refused changes stay kept');
      });
    }
  });
  const creations = api.events$.subscribe((event) => {
    if ('row_created' in event && tried.has(event.row_created.row_id)) retryRefusedUnder(event.row_created.row_id);
  });
  const acknowledged = api.events$.subscribe((event) => {
    // This page's own creation of the board was taken (its event may not come back here): the same.
    if ('ack' in event) for (const boardId of tried) if (!creationQueued(api, boardId)) retryRefusedUnder(boardId);
  });
  return () => {
    refusals.unsubscribe();
    creations.unsubscribe();
    acknowledged.unsubscribe();
  };
}

/**
 * Puts a new item on the board (a child node of it, after `afterId`). Its creation is queued before this returns
 * anything to wait for, so changes made to it later are queued (and sent) after it.
 */
export async function addBoardItem(api: SyncClient, boardId: string, item: BoardItem, afterId: string): Promise<void> {
  const now = new Date().toISOString();
  const values: Record<string, unknown> = { classes: [BOARD_ITEM_CLASS_ID], when_created: now, when_last_modified: now, [PARENT_CHILD_FIELD]: [] };
  for (const field of Object.keys(FIELD_COLUMNS) as (keyof BoardItemFields)[]) {
    const value = item[field];
    if (value !== null && value !== '') values[FIELD_COLUMNS[field]] = cellValue(field, value);
  }
  // Made in its own class's table (so it gets that class, not the Board class a node made in the Boards table gets).
  const created = api.createRow(BOARD_ITEM_CLASS_ID, item.id, values);
  const placed = placeBoardItem(api, boardId, item.id, afterId, '');
  await Promise.all([created, placed]);
}

/** Saves what changed of an item: one cell per changed field (a move is two). */
export async function changeBoardItem(api: SyncClient, itemId: string, changes: Partial<BoardItemFields>): Promise<void> {
  // All queued now, in this call: after the item's creation, before anything drawn later.
  await Promise.all((Object.keys(changes) as (keyof BoardItemFields)[]).map((field) => (
    api.upsertCellValue(itemId, FIELD_COLUMNS[field], cellValue(field, changes[field] as BoardItemFields[typeof field]), BOARD_CLASS_ID)
  )));
}

/** Puts an item in its new place in the board's stacking order (its list of children). */
export function placeBoardItem(api: SyncClient, boardId: string, itemId: string, afterId: string, beforeId: string): Promise<void> {
  return api.placeRelationItem(BOARD_CLASS_ID, boardId, PARENT_CHILD_FIELD, itemId, afterId, beforeId);
}

/** Takes an item off the board (into the recycle bin, like any node). */
export function removeBoardItem(api: SyncClient, itemId: string): Promise<void> {
  return api.deleteRow(BOARD_CLASS_ID, itemId);
}

/** Brings an item back from the recycle bin (an undone removal): it keeps its place on the board. */
export function restoreBoardItem(api: SyncClient, itemId: string): Promise<void> {
  return api.restoreRow(BOARD_CLASS_ID, itemId);
}

/** JSON text of a value with its objects' keys sorted: the same content gives the same text, in whatever order it was built. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => (inner && typeof inner === 'object' && !Array.isArray(inner)
    ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : inner));
}

/** Whether two values hold the same content (a look rebuilt with its keys in another order is no change). */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** The fields of `next` that differ from `known` (what to save). */
export function changedFields(known: BoardItemFields | undefined, next: BoardItemFields): Partial<BoardItemFields> {
  const changes: Partial<BoardItemFields> = {};
  for (const field of Object.keys(FIELD_COLUMNS) as (keyof BoardItemFields)[]) {
    const before = known?.[field];
    const after = next[field];
    const same = field === 'look' ? sameJson(before, after)
      : typeof after === 'number' ? Math.round(Number(before)) === Math.round(after) : before === after;
    if (!same) (changes as Record<string, unknown>)[field] = after;
  }
  return changes;
}

/** Which board item a cell edit or row event is about, when it is one of `itemIds`. */
export const BOARD_COLUMN_FIELD: ReadonlyMap<string, keyof BoardItemFields> = new Map(
  (Object.entries(FIELD_COLUMNS) as [keyof BoardItemFields, string][]).map(([field, column]) => [column, field]),
);
