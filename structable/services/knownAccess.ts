/**
 * What whoever uses the app may do with each table and node, as far as the server has told: every list of tables and
 * every page of rows says it. One store for the whole tab, so that menus, keys and the sync client all go by the same.
 * Not known (nothing read yet): everything is offered, and the server refuses what is not allowed.
 */
import { useSyncExternalStore } from 'react';
import type { ApiTable, ChildPlace, DataRow, PagedResponse } from '../types/table';
import { accessOfRow, allows, MY_LEVEL_FIELD, type Access } from './access';
import { CLASSES_TABLE_ID } from './hardcodedClasses';
import { nodeScope, TABLES_TABLE_ID } from './nodeScope';
import { shownTable } from './virtualTables';

/** Lists to which everyone adds what is theirs then: tables, classes, boards, tracked times (as sync_model's COMMON_CLASSES). */
export const OPEN_LISTS: ReadonlySet<string> = new Set([TABLES_TABLE_ID, CLASSES_TABLE_ID, 'board', 'board_item', 'time_periods']);

const ofTables = new Map<string, Access>();
/** The most they may give others of each table (`my_share_up_to`), where the server has told it. */
const shareUpToOfTables = new Map<string, Access>();
/** Only of nodes whose level is not that of the table they were read in. */
const ofNodes = new Map<string, Access>();
/** Nodes that were read with the level of their table, where another one may well have more (see toldAccessOfNode). */
const asTheirTable = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const nodeKey = (tableId: string, rowId: string) => `${nodeScope(tableId)}/${rowId}`;

function changed(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

/** `fresh`: just read from the server. An older copy only tells what is not known yet. Returns whether that is news. */
function learn(known: Map<string, Access>, key: string, access: Access, fresh: boolean): boolean {
  if (access === undefined || known.get(key) === access || (!fresh && known.has(key))) return false;
  known.set(key, access);
  return true;
}

export const accessOfTable = (tableId: string): Access => ofTables.get(shownTable(tableId));

/** The most they may give others of a table ('none': they may not share it; undefined: not told yet). */
export const shareUpToOfTable = (tableId: string): Access => shareUpToOfTables.get(shownTable(tableId));

/** Of a row: a node, or a table where the tables are listed. */
export function accessOfNode(tableId: string, rowId: string): Access {
  const own = tableId === TABLES_TABLE_ID ? ofTables.get(rowId) : ofNodes.get(nodeKey(tableId, rowId));
  return own ?? accessOfTable(tableId);
}

/**
 * The same, only as far as the server told it of this very row: in a table one may only look at, or a list to which
 * everyone adds, a row not read yet may be one's own. What is refused on this device goes by this.
 */
export function toldAccessOfNode(tableId: string, rowId: string): Access {
  if (tableId === TABLES_TABLE_ID) return ofTables.get(rowId);
  const [key, ofTable] = [nodeKey(tableId, rowId), accessOfTable(tableId)];
  return ofNodes.get(key) ?? (asTheirTable.has(key) || !rowsMayHaveMore(tableId, ofTable) ? ofTable : undefined);
}

const rowsMayHaveMore = (tableId: string, ofTable: Access): boolean => OPEN_LISTS.has(tableId) || !allows(ofTable, 'edit');

/** From a list of tables, or of one table. */
export function learnTables(tables: readonly Pick<ApiTable, 'id' | 'my_level' | 'my_share_up_to'>[], fresh: boolean): void {
  const learned = tables.map((table) => {
    const level = learn(ofTables, table.id, table.my_level, fresh);
    const shareUpTo = learn(shareUpToOfTables, table.id, table.my_share_up_to, fresh);
    return level || shareUpTo;
  });
  if (learned.some(Boolean)) changed();
}

/** From a page of rows: its table's level, and those of the rows that differ from it. */
export function learnPage(tableId: string, page: Pick<PagedResponse, 'data' | 'my_level' | 'my_share_up_to'>, fresh: boolean): void {
  if (page.my_level === undefined) return;
  const level = learn(ofTables, shownTable(tableId), page.my_level, fresh);
  const shareUpTo = learn(shareUpToOfTables, shownTable(tableId), page.my_share_up_to, fresh);
  const table = level || shareUpTo;
  const rows = page.data.map((row) => learnRow(tableId, row, page.my_level, fresh));
  if (table || rows.some(Boolean)) changed();
}

function learnRow(tableId: string, row: DataRow, ofTable: Access, fresh: boolean): boolean {
  if (typeof row.id !== 'string') return false;
  if (tableId === TABLES_TABLE_ID) {
    const shareUpTo = typeof row['my_share_up_to'] === 'string' ? row['my_share_up_to'] as Access : undefined;
    const level = learn(ofTables, row.id, accessOfRow(row, ofTable), fresh);
    const share = learn(shareUpToOfTables, row.id, shareUpTo, fresh);
    return level || share;
  }
  const key = nodeKey(tableId, row.id);
  if (row[MY_LEVEL_FIELD] === undefined && rowsMayHaveMore(tableId, ofTable)) asTheirTable.add(key);
  // As on its table: worth keeping only where something else was known.
  const isSaid = row[MY_LEVEL_FIELD] !== undefined || ofNodes.has(key);
  return isSaid && learn(ofNodes, key, accessOfRow(row, ofTable), fresh);
}

/** Something made on this device just now: whoever may change what it is made under may change it. */
export function learnMade(tableId: string, rowId: string, isSignedIn: boolean, under?: ChildPlace): void {
  const ofTable = accessOfTable(tableId);
  const access = under ? accessOfNode(under.parentTableId ?? tableId, under.parentId) : accessOfMaker(tableId, ofTable, isSignedIn);
  if (access === ofTable) return;
  const isNews = tableId === TABLES_TABLE_ID ? learn(ofTables, rowId, access, true) : learn(ofNodes, nodeKey(tableId, rowId), access, true);
  if (isNews) changed();
}

/** Of what is made in an open list: it is its maker's. Made signed out it is open to everyone (as the server does it). */
function accessOfMaker(tableId: string, ofTable: Access, isSignedIn: boolean): Access {
  if (ofTable === undefined || !OPEN_LISTS.has(tableId)) return ofTable;
  if (isSignedIn) return 'owner';
  return allows(ofTable, 'edit') ? ofTable : 'edit';
}

/** Someone else signed in, or nobody any more: all of it is to be told again. */
export function forgetAccess(): void {
  if (ofTables.size + ofNodes.size + shareUpToOfTables.size === 0) return;
  ofTables.clear();
  shareUpToOfTables.clear();
  ofNodes.clear();
  asTheirTable.clear();
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Changes whenever something else is known: what is drawn by it is drawn again. */
export const useAccessVersion = (): number => useSyncExternalStore(subscribe, () => version, () => 0);

export const useAccessOfTable = (tableId: string): Access => useSyncExternalStore(subscribe, () => accessOfTable(tableId), () => undefined);

export const useShareUpToOfTable = (tableId: string): Access => useSyncExternalStore(subscribe, () => shareUpToOfTable(tableId), () => undefined);

export const useAccessOfNode = (tableId: string, rowId: string): Access =>
  useSyncExternalStore(subscribe, () => accessOfNode(tableId, rowId), () => undefined);
