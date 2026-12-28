import { openDB, type IDBPDatabase } from 'idb';
// Written by `npm run snapshot -- mcon`; compiled into the bundle so offline tables need no request at all.
import bundledSnapshot from '../data/snapshots/tables.json';
import type { ApiCustomColumn, ApiHiddenColumn, ApiTable, DataRow, PagedResponse, RowClass } from '../types/table';
import logger from '../utils/logger';
import { HAS_BACKEND } from './apiBase';
import { session$ } from './auth';

/**
 * Offline copies of backend reads, so tables stay readable when the backend is
 * down or not deployed at all (e.g. a Vercel deploy of this frontend alone).
 *
 * Every successful read is cached in IndexedDB under its REST path. A failed
 * read, or any read when no backend is configured, is answered from the fresher
 * of that cache and the bundled snapshot. Writes are unaffected: they queue
 * locally as always.
 *
 * The latest answer per path is also kept in RAM, so a view opened again (browser Back, switching tables)
 * paints at once from `peekRead` while the live read refreshes it; `cachedRead` adds IndexedDB for a fresh
 * page load.
 *
 * Everyone has their own copies: what one person read here is never shown to the next one who uses this browser.
 */

type TableSnapshot = {
  table: ApiTable;
  columns: ApiCustomColumn[];
  rows: DataRow[];
  rowClasses: RowClass[];
  hiddenColumns: ApiHiddenColumn[];
};

export type Snapshot = { exportedAt: string; tables: Record<string, TableSnapshot> };

/** `path`: whose it is and what was read (copyKey). */
type CachedRead = { path: string; value: unknown; fetchedAt: string };

const SNAPSHOT = bundledSnapshot as unknown as Snapshot;
const CACHE_DB_NAME = 'structable-read-cache';
const CACHE_STORE = 'reads';
/** Some mobile browsers (e.g. in-app WebViews) never settle indexedDB.open; don't let that block the table. */
const CACHE_READ_TIMEOUT_MS = 2_000;
/** Snapshot rows are already in the table's manual order, so sort needs no work offline. */
const PAGING_PARAMS = new Set(['page', 'per_page', 'sort']);

let cacheDbPromise: Promise<IDBPDatabase> | null = null;

/** A copy of a read and when the read was asked for (ms): changes sent after that may be missing from it. */
export type ReadCopy<T> = { value: T; readAt: number; /** Just read from the server, not a copy kept here. */ isLive?: boolean; /** Why it is a copy: the server's answer was asked for, and did not come. */ failure?: unknown };

/** Under what the copy of `path` is kept for whoever is signed in (or for visitors). */
const copyKey = (path: string): string => `${session$.value?.user.id ?? ''} ${path}`;

/** Most recent answers kept in RAM (oldest dropped first). */
const MEMORY_LIMIT = 300;
const memory = new Map<string, ReadCopy<unknown>>();

function remember(key: string, copy: ReadCopy<unknown>): void {
  memory.delete(key);
  memory.set(key, copy);
  if (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value as string);
}

/** This tab's latest answer for `path`, synchronously (undefined when it has none). */
export function peekRead<T>(path: string): ReadCopy<T> | undefined {
  return memory.get(copyKey(path)) as ReadCopy<T> | undefined;
}

/** This device's latest copy of `path` without asking the backend: RAM, else IndexedDB or the bundled snapshot. */
export async function cachedRead<T>(path: string): Promise<ReadCopy<T> | undefined> {
  const inMemory = peekRead<T>(path);
  if (inMemory) return inMemory;
  const key = copyKey(path);
  const offline = await offlineCopy<T>(path);
  if (offline && !memory.has(key)) remember(key, offline);
  return offline;
}

function openCache(): Promise<IDBPDatabase> {
  cacheDbPromise ??= openDB(CACHE_DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore(CACHE_STORE, { keyPath: 'path' });
    },
  });
  return cacheDbPromise;
}

async function readCache(key: string): Promise<CachedRead | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`IndexedDB did not answer within ${CACHE_READ_TIMEOUT_MS} ms`)), CACHE_READ_TIMEOUT_MS);
  });
  try {
    const db = await Promise.race([openCache(), timeout]);
    return await Promise.race([db.get(CACHE_STORE, key) as Promise<CachedRead | undefined>, timeout]);
  } catch (error) {
    logger.warn({ key, error: String(error) }, 'could not read cached backend read');
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** `live()`, kept on this device as the copy of `path`. */
export async function readFresh<T>(path: string, live: () => Promise<T>): Promise<ReadCopy<T>> {
  // As whoever is signed in now: someone else may be by the time of the answer.
  const key = copyKey(path);
  const readAt = Date.now();
  const value = await live();
  saveRead(key, value, readAt);
  return { value, readAt, isLive: true };
}

/**
 * `live()` when a backend is configured and answers; otherwise the freshest offline copy of `path`. With when it was
 * read: an offline copy misses every change made since it was saved, not only those made during this read.
 */
export async function readThrough<T>(path: string, live: () => Promise<T>): Promise<ReadCopy<T>> {
  if (!HAS_BACKEND) {
    const offline = await offlineCopy<T>(path);
    if (offline === undefined) throw new Error(`No backend configured (NEXT_PUBLIC_API_URL) and no offline copy of ${path}`);
    return offline;
  }
  try {
    return await readFresh(path, live);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    const offline = await offlineCopy<T>(path);
    if (offline === undefined) throw error;
    logger.warn({ path, error: String(error) }, 'backend read failed; showing offline copy');
    return { ...offline, failure: error };
  }
}

/** Whether the copy kept under `key` is of `own` itself, under it, or of it with a query (`/sharing?…`). */
export function isCopyOf(key: string, own: string): boolean {
  return key === own || key.startsWith(`${own}/`) || key.startsWith(`${own}?`);
}

/**
 * The read paths that may hold what a table shows: the table and everything under it (rows, columns, its
 * history), and the lists kept whole (remarks, flags, who has access, the history of everything), which name
 * its nodes among others. Those are read again whole, as whoever may still see them.
 */
export function readPathsOfTable(tableId: string): string[] {
  return [`/tables/${encodeURIComponent(tableId)}`, '/remarks', '/flags', '/sharing', '/history'];
}

/** The table that the copy kept under `key` is of (undefined: of none, or someone else's); `own`: what the keys of whoever is signed in start with. */
export function tableOfCopy(key: string, own: string): string | undefined {
  const under = `${own}/tables/`;
  return key.startsWith(under) ? decodeURIComponent(key.slice(under.length).split(/[/?]/, 1)[0]) : undefined;
}

/** The tables this device keeps something of for whoever is signed in. */
export async function tablesWithCopies(): Promise<string[]> {
  const own = copyKey('');
  const db = await openCache();
  const keys = [...memory.keys(), ...(await db.getAllKeys(CACHE_STORE)).map(String)];
  return [...new Set(keys.map((key) => tableOfCopy(key, own)).filter((tableId) => tableId !== undefined))];
}

/** Drops this device's copies of everything read under `path` (its own too), of whoever is signed in. */
export async function forgetReads(path: string): Promise<void> {
  const own = copyKey(path);
  for (const key of [...memory.keys()]) if (isCopyOf(key, own)) memory.delete(key);
  const db = await openCache();
  await db.delete(CACHE_STORE, own);
  for (const under of [`${own}/`, `${own}?`]) {
    await db.delete(CACHE_STORE, IDBKeyRange.bound(under, `${under}\uffff`));
  }
}

/** A table is no longer shared with whoever uses the app: nothing this device kept of it stays (readPathsOfTable). */
export async function forgetTableReads(tableId: string): Promise<void> {
  await Promise.all(readPathsOfTable(tableId).map((path) => forgetReads(path)));
}

function saveRead(key: string, value: unknown, readAt: number): void {
  remember(key, { value, readAt });
  const record: CachedRead = { path: key, value, fetchedAt: new Date(readAt).toISOString() };
  openCache()
    .then((db) => db.put(CACHE_STORE, record))
    .catch((error) => logger.warn({ key, error: String(error) }, 'could not cache backend read'));
}

/** The fresher of the IndexedDB copy and the bundled snapshot. */
async function offlineCopy<T>(path: string): Promise<ReadCopy<T> | undefined> {
  const cached = await readCache(copyKey(path));
  const fromSnapshot = snapshotRead(SNAPSHOT, path);
  if (cached && (fromSnapshot === undefined || cached.fetchedAt > SNAPSHOT.exportedAt)) {
    return { value: cached.value as T, readAt: Date.parse(cached.fetchedAt) };
  }
  return fromSnapshot === undefined ? undefined : { value: fromSnapshot as T, readAt: Date.parse(SNAPSHOT.exportedAt) };
}

/** Answers a REST read path from the snapshot; undefined for paths it does not cover. */
export function snapshotRead(snapshot: Snapshot, path: string): unknown {
  const url = new URL(path, 'http://snapshot.invalid');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const tables = Object.values(snapshot.tables);
  if (parts.length === 1) {
    switch (parts[0]) {
      case 'tables': return tables.map((entry) => entry.table);
      case 'hidden-columns': return tables.flatMap((entry) => entry.hiddenColumns);
      // Global and possibly private, so never bundled into a published snapshot.
      case 'flags':
      case 'remarks':
      case 'hidden-rows': return [];
      default: return undefined;
    }
  }
  const [root, tableId, resource] = parts;
  if (root !== 'tables' || parts.length !== 3) return undefined;
  const table = snapshot.tables[tableId];
  switch (resource) {
    case 'row-classes': return table?.rowClasses ?? [];
    case 'custom-columns': return table?.columns;
    case 'data-rows': return table && pageOfRows(table.rows, url.searchParams, path);
    default: return undefined;
  }
}

const LIKE_SUFFIX = '_like';

const containsText = (value: unknown, needle: string) =>
  (typeof value === 'string' || typeof value === 'number') && String(value).toLowerCase().includes(needle);

/** Offline stand-in for backend_rs's `q` (any text field) and `<column>_like` (comma = OR) searches. */
function searchRows(rows: DataRow[], params: URLSearchParams, path: string): DataRow[] {
  let matching = rows;
  const ignored: string[] = [];
  params.forEach((value, key) => {
    if (PAGING_PARAMS.has(key)) return;
    if (key === 'q') {
      const needle = value.trim().toLowerCase();
      matching = matching.filter((row) => Object.values(row).some((cell) => containsText(cell, needle)));
    } else if (key.endsWith(LIKE_SUFFIX)) {
      const column = key.slice(0, -LIKE_SUFFIX.length);
      const needles = value.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean);
      matching = matching.filter((row) => needles.some((needle) => containsText(row[column], needle)));
    } else {
      ignored.push(key);
    }
  });
  if (ignored.length > 0) logger.warn({ path, ignored }, 'offline rows ignore these filters');
  return matching;
}

function pageOfRows(rows: DataRow[], params: URLSearchParams, path: string): PagedResponse {
  const matching = searchRows(rows, params, path);
  const page = Math.max(1, Number(params.get('page')) || 1);
  const perPage = Math.max(1, Number(params.get('per_page')) || matching.length || 1);
  return { data: matching.slice((page - 1) * perPage, page * perPage), total: matching.length, page, per_page: perPage };
}
