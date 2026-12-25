import type { SyncClient } from './syncClient';
import type { DataRow } from '../types/table';
import { cachedAllRows, childIdsOf, fetchAllRows, peekAllRows, PARENT_CHILD_FIELD } from './rowTree';
import { newId } from '../utils/ids';
import logger from '../utils/logger';

/**
 * Whiteboards on the same data model as tables: a board is a node of class Board; what is drawn on it are its
 * children, nodes of class Board item (a shape's text is the node's name). Where an item sits is in plain cells
 * (moving it changes two of them), how it looks in one JSON text cell. So a board opens as a tree table too
 * (`/t/board/<board>`), and its items are nodes like any other: searchable, commentable, linkable.
 * Both classes, their tables and columns are the app's own: the server makes them (backend_rs/src/own_tables.rs).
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

const COLUMN_TITLES: Readonly<Record<string, string>> = {
  [BOARD_FIELDS.x]: 'Board X',
  [BOARD_FIELDS.y]: 'Board Y',
  [BOARD_FIELDS.width]: 'Board Width',
  [BOARD_FIELDS.height]: 'Board Height',
  [BOARD_FIELDS.look]: 'Board Look',
  [BOARD_FIELDS.node]: 'Board Node',
  [BOARD_FIELDS.table]: 'Board Table',
};

/** A board column's name in words ("Board Look"), for what speaks of changes; undefined for other columns. */
export const boardColumnTitle = (columnId: string): string | undefined => COLUMN_TITLES[columnId];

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
  const kept = boardOfTables(await Promise.all(BOARD_TABLES.map((tableId) => cachedAllRows(api, tableId))), boardId);
  return kept ?? boardMadeHere(api, boardId);
}

/** A board that is only in the changes of this device so far (the boards were never read here, or there are none yet). */
function boardMadeHere(api: SyncClient, boardId: string): Board | undefined {
  const made = boardOfTables(BOARD_TABLES.map((tableId) => api.rowsMadeHere(tableId)), boardId);
  return made?.board ? made : undefined;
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
  return id;
}

/**
 * Puts a new item on the board (a child node of it, after `afterId`). Its creation is queued before this returns
 * anything to wait for, so changes made to it later are queued (and sent) after it.
 */
export async function addBoardItem(api: SyncClient, boardId: string, item: BoardItem, afterId: string): Promise<void> {
  const now = new Date().toISOString();
  const values: Record<string, unknown> = { classes: [BOARD_ITEM_CLASS_ID], when_created: now, when_last_modified: now };
  for (const field of Object.keys(FIELD_COLUMNS) as (keyof BoardItemFields)[]) {
    const value = item[field];
    if (value !== null && value !== '') values[FIELD_COLUMNS[field]] = cellValue(field, value);
  }
  // Made in its own class's table (so it gets that class, not the Board class a node made in the Boards table gets).
  await api.createRow(BOARD_ITEM_CLASS_ID, item.id, values, { parentId: boardId, afterId, parentTableId: BOARD_CLASS_ID });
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
