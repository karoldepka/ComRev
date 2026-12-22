// Thin TypeScript wrapper around the Rust/WASM SyncClient.
//
// Exposes:
//   - `events$`      — Observable<ServerEvent> from the gRPC Subscribe stream
//   - `queueLength$` — BehaviorSubject<number> that tracks pending upload count
//   - Mutation methods matching the tableApi.ts interface (for easy migration)
//
// The WASM module is loaded lazily on first call to `getSyncClient()`.
// Once loaded it is a singleton; safe to call from multiple components.

import { BehaviorSubject, NEVER, Observable, Subject } from 'rxjs';
import { filter, first, share, takeUntil } from 'rxjs/operators';
import logger from '../utils/logger';
import { backendFetch, GRPC_BASE, HAS_BACKEND, REST_BASE } from './apiBase';
import { cachedRead, peekRead, readThrough, type ReadCopy } from './offlineReads';
import { supabase } from './auth';
import { reloadIfStreamLeaked, startSharedServerEvents } from './sharedEventStream';
import { CREATE_TABLE_KIND, supersededByOwnChanges, overlayColumns, overlayFlags, overlayGrants, overlayHiddenColumns, overlayHiddenRows, overlayRemarks, overlayRows, overlayTables } from './queuedOverlay';
import type { UsedNode } from './recentlyUsed';
import { withOwnEmail, type HistoryEntry, type HistoryPage, type HistoryReader, type HistoryScope } from './history';
import { askForPersistentStorage } from './persistentStorage';
import { fetchLiveNodeSharing, sharingPath, type NodeSharing } from './sharing';
import type { RuleScope } from './validation';
import { viewRuleField } from './viewRules';
import { viewSummaryField, type SummaryPart } from './viewSummaries';
import { columnOptionField, type ColumnOptionKey } from './viewColumnOptions';
import type { ApiCustomColumn, ApiFlag, ApiHiddenColumn, ApiHiddenRow, ApiRemark, ColumnSetting, PagedResponse } from '../types/table';
import { COLUMNS_SCOPE, columnSettingValue } from '../types/table';
import { isVirtualTableId } from './virtualTables';
import { localStore } from './localStore';

// ── Proto-aligned event types (mirrors structable.proto ServerEvent) ──────────

export type FlagData      = { id: string; key: string; color: string };
export type RemarkTarget  = { row_id: string; column_id: string };
export type RemarkData    = { id: string; body: string; kind: 'note'|'comment'; is_private: boolean; user_ids_can_read: string[]; resolved_at: string; targets: RemarkTarget[] };
/** Someone's pointer and selection on a node (a board), live; `gone` when their page closed. */
export type PresenceData  = { session_id: string; table_id: string; row_id: string; name: string; color: string; x: number; y: number; selected_ids: string[]; gone: boolean; elements_json?: string };
export type HiddenRowData = { id: string; row_id: string };
export type HiddenColData = { id: string; column_id: string };
export type CustomColData = {
  id: string;
  title: string | null;
  expression: string;
  position_before: string;
  position_after: string;
  read_only: boolean;
  readOnly: boolean;
  types: string[];
  source_path: string[] | null;
  parent_ids: string[];
  is_group: boolean;
  is_frozen: boolean;
  data_types: string[];
};
export type RowClassData = { id: string; table_id: string; name: string; color: string };
export type ManyToManyData = { table_id: string; row_id: string; field_id: string; item_ids: string[] };
/** `hlc`: the device clock of the edit that set the value (empty when unknown). */
export type CellValueData  = { table_id: string; row_id: string; col_id: string; value: unknown; hlc?: string };
export type RowDeletedData = { table_id: string; row_id: string };
/** A row created through the sync queue (any client); `row` is the stored row. */
export type RowCreatedData = { table_id: string; row_id: string; row: Record<string, unknown> | null };

/** A change waiting in the local queue (IndexedDB) to reach the server. */
export type QueuedChange = {
  id: string;
  /** Generic wording from sync_core (ids, not names); see describeQueuedChange for the readable one. */
  description: string;
  enqueued_at: number;
  /** When it was done (the device's hybrid logical clock): of two edits of a cell, the later wins. */
  hlc?: string;
  kind: string;
  data: Record<string, unknown>;
  /** Failed attempts to send it so far, and why the last one failed. */
  retries?: number;
  last_error?: string | null;
  /** Being sent right now. */
  sending?: boolean;
};

/** A change the server refused: kept on this device until the user retries or discards it. */
export type RejectedChange = QueuedChange & { reason: string; rejected_at: number };

/** Server answer to a write on a soft-deleted row (HTTP 410 Gone). */
export const isRowDeletedError = (err: unknown) => /HTTP 410\b/.test(String(err instanceof Error ? err.message : err));

export type EventKind = 0 | 1; // 0=UPSERT, 1=DELETE

export type StoreErrorData = { method: string; message: string };

/**
 * The operation that caused an event and which of its events this is: the same id as in the queue of the device
 * that made the change and in the server's log. Absent when no operation caused it.
 */
type CausedBy = { operation_id?: string; operation_part?: number };

export type ServerEvent = CausedBy & (
  | { ack:         { op_id: string; response: Uint8Array } }
  | { error:       { op_id: string; message: string } }
  | { flag:        { kind: EventKind; data: FlagData } }
  | { remark:      { kind: EventKind; data: RemarkData } }
  | { hidden_row:  { kind: EventKind; data: HiddenRowData } }
  | { hidden_col:  { kind: EventKind; data: HiddenColData } }
  | { custom_col:  { kind: EventKind; data: CustomColData } }
  | { row_class:   { kind: EventKind; data: RowClassData } }
  | { many_to_many:{ kind: EventKind; data: ManyToManyData } }
  | { cell_value:  CellValueData }
  | { matrix_cell: CellValueData & { instance_id: string } }
  | { row_deleted: RowDeletedData }
  | { row_created: RowCreatedData }
  | { node_grant:  { table_id: string; row_id: string; principal: string; level: string } }
  | { presence:    PresenceData & { user_id: string } }
  | { store_error: StoreErrorData }
  /** The live stream reconnected: changes made elsewhere meanwhile were missed, so re-read quietly. */
  | { resync: Record<string, never> }
);

// ── WASM module type (generated by wasm-pack) ──────────────────────────────────

interface WasmSyncClient {
  new (baseUrl: string): WasmSyncClient;
  init(): Promise<void>;
  set_on_queue_change(cb: (count: number) => void): void;
  set_on_error(cb: (msg: string) => void): void;
  subscribe(onEvent: (json: string) => void): () => void;
  listen(onEvent: (json: string) => void): void;
  /** Whether this tab knows the operation behind an event; it takes note of the event, so ask once per event. */
  meet_operation(operationId: string, part: number, hlc?: string): 'own' | 'seen' | 'new';
  queue_length(): number;
  get_queue_summary(): string;
  get_rejected_summary(): string;
  /** JSON log entries of the queued changes in a history (nothing given: all of them), newest first. */
  waiting_history(tableId?: string, rowId?: string, columnId?: string, who?: string): string;
  /** A page of a history (JSON, as the server's) from the operations kept on this device for good. */
  kept_history(tableId?: string, rowId?: string, columnId?: string, who?: string, before?: string): Promise<string>;
  /** JSON list of the nodes the signed-in user opened or edited last in this browser, latest first. */
  recently_used(tableId: string | undefined, limit: number): Promise<string>;
  /** Keeps what a page of the server's history (JSON) tells. */
  keep_history(pageJson: string): Promise<void>;
  retry_rejected(opId: string): Promise<void>;
  discard_rejected(opId: string): Promise<void>;
  /** Who is signed in (nothing: signed out): changes are sent, and kept histories read, as them. */
  set_signed_in(userId?: string, token?: string): void;
  trigger_flush(): void;
  /** Check the device store for changes still to send (another tab's, an earlier session's), then send. */
  rescan(): Promise<void>;

  upsert_flag(key: string, color: string): Promise<void>;
  delete_flag(key: string): Promise<void>;
  upsert_remark(existingId: string | null, kind: string, body: string, targetsJson: string): Promise<string>;
  delete_remark(id: string): Promise<void>;
  add_hidden_row(rowId: string): Promise<void>;
  remove_hidden_row(rowId: string): Promise<void>;
  add_hidden_column(columnId: string): Promise<void>;
  remove_hidden_column(columnId: string): Promise<void>;
  create_custom_column(payloadJson: string): Promise<string>;
  delete_custom_column(id: string): Promise<void>;
  create_row_class(tableId: string, id: string, name: string, color: string): Promise<void>;
  delete_row_class(tableId: string, id: string): Promise<void>;
  set_many_to_many(tableId: string, rowId: string, fieldId: string, itemIdsJson: string): Promise<void>;
  place_relation_item(tableId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void>;
  remove_relation_item(tableId: string, rowId: string, fieldId: string, itemId: string): Promise<void>;
  move_relation_item(tableId: string, fromRowId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void>;

  fetch_flags(): Promise<string>;
  send_presence(presenceJson: string): Promise<void>;
  fetch_remarks(): Promise<string>;
  fetch_hidden_rows(): Promise<string>;
  fetch_hidden_columns(): Promise<string>;
  fetch_custom_columns(tableId: string): Promise<string>;
  fetch_data_rows(tableId: string, paramsJson: string): Promise<string>;

  // Rows: create_row / delete_row / upsert_cell_value are queued (IndexedDB first); tables are REST.
  fetch_tables(): Promise<string>;
  create_table(payloadJson: string): Promise<string>;
  patch_table(id: string, patchJson: string): Promise<string>;
  delete_table(id: string): Promise<void>;
  nuke_db(): Promise<void>;
  create_row(tableId: string, rowId: string, valuesJson: string): Promise<void>;
  delete_row(tableId: string, rowId: string): Promise<void>;
  restore_row(tableId: string, rowId: string): Promise<void>;
  touch_row(tableId: string, rowId: string, when: string): Promise<void>;
  place_row(tableId: string, rowId: string, afterId: string, beforeId: string): Promise<void>;
  upsert_cell_value(tableId: string, rowId: string, colId: string, valueJson: string, baseJson?: string): Promise<void>;
  set_matrix_cell(tableId: string, rowId: string, colId: string, instanceId: string, valueJson: string): Promise<void>;
  set_node_grant(tableId: string, rowId: string, principal: string, level: string): Promise<void>;
  set_column_frozen(tableId: string, columnId: string, isFrozen: boolean): Promise<string>;
  set_column_source_path(tableId: string, columnId: string, pathJson: string): Promise<string>;
}

interface WasmModule {
  SyncClient: new (baseUrl: string) => WasmSyncClient;
}

// ── Singleton plumbing ─────────────────────────────────────────────────────────

/** The relation of the column tree (docs/columns-as-nodes.md). */
const PARENT_CHILD_FIELD = 'parent_child';
const WASM_ASSET_VERSION = String(Date.now());

let _wasm: WasmModule | null = null;

/**
 * The tab's one sync client, kept on globalThis: a hot reload in development re-runs this module, and a second
 * client would open more connections (its stream can't be stopped) and flush the same queue as the first.
 */
type ClientSlot = { initPromise: Promise<SyncClient> | null; client: SyncClient | null };
const SLOT_KEY = '__structableSyncClient';
const slot: ClientSlot = ((globalThis as Record<string, unknown>)[SLOT_KEY] as ClientSlot | undefined)
  ?? ((globalThis as Record<string, unknown>)[SLOT_KEY] = { initPromise: null, client: null } satisfies ClientSlot);

const rowClassesPath = (tableId: string) => `/tables/${encodeURIComponent(tableId)}/row-classes`;

/** How long, and how many, sent changes are remembered for laying over older copies. */
const SENT_MEMORY_MS = 30 * 60_000;
const SENT_MEMORY_LIMIT = 2_000;
/** Sent changes kept on the device across reloads (the newest; values can be long, so fewer than in RAM). */
const SENT_MEMORY_STORED_LIMIT = 300;

/** A change the server has, and when it got there (ms). */
export type SentChange = { change: QueuedChange; sentAt: number };
/** How long after sending a change the server's echo of it may still arrive (the event stream lags the reply). */
const OWN_ECHO_WINDOW_MS = 3_000;

/** Sent changes still worth knowing at `now` (newest `limit`), one per change id. */
function recentSent(entries: SentChange[], now: number, limit: number): SentChange[] {
  const byId = new Map(entries.filter((entry) => now - entry.sentAt < SENT_MEMORY_MS).map((entry) => [entry.change.id, entry]));
  return [...byId.values()].sort((a, b) => a.sentAt - b.sentAt).slice(-limit);
}

/** A backend read: its REST path (key of the offline copies), the live call, and how queued changes show on it. */
type ReadOverlay<T> = (value: T, queue: QueuedChange[]) => T;
type ReadSpec<T> = { path: string; live: () => Promise<T>; overlay: ReadOverlay<T> };

/** Table-wide extras every table view needs besides rows and columns. */
export type TableExtras = { flags: ApiFlag[]; hiddenColumns: ApiHiddenColumn[]; hiddenRows: ApiHiddenRow[]; remarks: ApiRemark[] };

async function loadWasm(): Promise<WasmModule> {
  if (_wasm) return _wasm;
  logger.info({ baseUrl: GRPC_BASE }, 'loading sync_core wasm');
  // wasm-pack --target web outputs sync_core.js + sync_core_bg.wasm into public/wasm/
  // Next.js serves public/ as static assets.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = await import(/* webpackIgnore: true */ `/wasm/sync_core.js?v=${WASM_ASSET_VERSION}` as any);
  // --target web requires calling the default init() to fetch + instantiate the .wasm binary.
  await mod.default(`/wasm/sync_core_bg.wasm?v=${WASM_ASSET_VERSION}`);
  _wasm = mod as WasmModule;
  logger.info('sync_core wasm loaded');
  return _wasm;
}

/** A JSON list from sync_core; unreadable is logged (never silently empty: the status must not say "synced"). */
function parseSummary<T>(json: string, what: string): T[] {
  try {
    return JSON.parse(json) as T[];
  } catch (error) {
    logger.error({ error: String(error), what }, 'sync_core returned an unreadable list');
    throw new Error(`Could not read the ${what} of this device`);
  }
}

// ── SyncClient wrapper ─────────────────────────────────────────────────────────

export class SyncClient {
  readonly events$:      Observable<ServerEvent>;
  readonly queueLength$: BehaviorSubject<number>;
  /** Each change the server refuses (out of the queue, kept in `rejected$`), as it happens: the user must be told. */
  readonly refusals$ = new Subject<RejectedChange>();
  /** Refused changes kept on this device (Retry / Discard in the sync panel). */
  readonly rejected$ = new BehaviorSubject<RejectedChange[]>([]);

  private inner:   WasmSyncClient;
  private destroy$ = new Subject<void>();
  /** The queue as last seen, to tell which changes have since been sent. */
  private lastQueue: QueuedChange[] = [];
  /** Changes sent recently and when: laid over copies read before they were sent (so they never seem undone). */
  // Kept on the device too (other tabs' included), so a reload's first paint already shows what was sent.
  private sent: SentChange[] = recentSent(localStore.getSentChanges<SentChange>(), Date.now(), SENT_MEMORY_LIMIT);
  /** Tables whose creation (sent directly, not queued) is on its way: every read lists them meanwhile. */
  private creatingTables = new Map<string, QueuedChange>();
  /** Changes the server refused: they leave the queue too, but must not show as done. */
  private refusedIds = new Set<string>();

  private constructor(inner: WasmSyncClient, events$: Observable<ServerEvent>, queueLength$: BehaviorSubject<number>) {
    this.inner       = inner;
    this.events$     = events$;
    this.queueLength$ = queueLength$;
  }

  static async create(): Promise<SyncClient> {
    const wasm = await loadWasm();
    const inner = new wasm.SyncClient(GRPC_BASE);
    const queueLength$ = new BehaviorSubject<number>(inner.queue_length());

    inner.set_on_queue_change((count) => {
      logger.debug({ count }, 'sync queue length changed');
      client?.noteSentChanges();
      client?.rejected$.next(client.getRejectedChanges());
      queueLength$.next(count);
    });
    let client: SyncClient | null = null;
    inner.set_on_error((msg) => {
      logger.error({ msg }, 'sync_core: change rejected');
      const refusedId = /^Op (\S+) rejected/.exec(msg)?.[1];
      if (!refusedId) return;
      client?.refusedIds.add(refusedId);
      // Read after this callback: sync_core is still at work in it.
      queueMicrotask(() => {
        const refused = client?.getRejectedChanges().find((change) => change.id === refusedId);
        if (refused) client?.refusals$.next(refused);
      });
    });

    // Server events for this tab's whole life, from the one stream all tabs share (a stream can't be stopped, so
    // it is never re-opened per consumer). Without a backend there is nothing to stream.
    const serverEvents$ = new Subject<ServerEvent>();
    if (HAS_BACKEND) {
      startSharedServerEvents(inner, (json: string) => {
        logger.debug({ json }, 'sync event received');
        serverEvents$.next(JSON.parse(json) as ServerEvent);
      });
    }
    // A value older than this device's queued edit of the same cell (e.g. our own previous edit coming back while
    // the next one waits) is not shown: the screen keeps the later edit, which wins on the server too.
    // Judged once per event and shared: the judging remembers the event as seen, so judging it again for each
    // listener would give it to the first listener only (a page listening in several places missed others' changes).
    const events$ = HAS_BACKEND
      ? serverEvents$.pipe(filter((event) => {
          if (client?.alreadyShown(event)) {
            logger.debug({ event }, 'sync event of an operation this tab made or showed before: not shown again');
            return false;
          }
          const older = client !== null && client.supersedes(event);
          if (older) logger.debug({ event }, 'sync event older than an edit made here: not shown');
          return !older;
        }), share())
      : NEVER;

    client = new SyncClient(inner, events$, queueLength$);
    // Queued changes go out as the signed-in user: the token is in place before the first flush (init).
    const { data: { session } } = await supabase.auth.getSession();
    inner.set_signed_in(session?.user.id, session?.access_token);
    supabase.auth.onAuthStateChange((_event, next) => {
      inner.set_signed_in(next?.user.id, next?.access_token);
      if (next) client?.triggerFlush();
    });
    client.lastQueue = client.getQueueSummary();
    await inner.init();
    logger.info({ queueLength: inner.queue_length() }, 'sync client initialized');
    queueLength$.pipe(first((waiting) => waiting > 0)).subscribe(() => { void askForPersistentStorage(); });

    client.rejected$.next(client.getRejectedChanges());
    // Loaded later, not imported: boards use this client (an import would go round in a circle).
    const startedClient = client;
    void import('./boards')
      .then(({ recoverMissingBoards }) => recoverMissingBoards(startedClient))
      .catch((error: unknown) => logger.error({ error: String(error) }, 'sync: could not start recovering missing boards'));

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        logger.info('browser online; triggering sync flush');
        client.triggerFlush();
      });
      // Back to this tab (e.g. a phone waking up): send what waits now instead of after the retry back-off.
      document.addEventListener('visibilitychange', () => {
        // Hidden: often the last moment before a phone freezes or closes the tab, so send now.
        if (document.visibilityState !== 'visible') { client.triggerFlush(); return; }
        // Another tab may have left changes on the device meanwhile: take those too, then send.
        inner.rescan().catch((error: unknown) => logger.error({ error: String(error) }, 'sync: device queue rescan failed'));
      });
    }

    return client;
  }

  destroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get queueLength(): number {
    return this.inner.queue_length();
  }

  /**
   * Whether this tab has nothing to learn from an event: it processed it before (the change was sent twice, the
   * stream moved to another tab), or it made the deletion itself. Other own changes go on: a node may have been made
   * by another part of the page than the one showing it (a timer's period), and the server may have combined a change
   * with someone else's (a merged text, a list of children, a computed place).
   */
  private alreadyShown(event: ServerEvent): boolean {
    if (!event.operation_id) return false;
    const edited = 'cell_value' in event ? event.cell_value.hlc : 'matrix_cell' in event ? event.matrix_cell.hlc : undefined;
    const known = this.inner.meet_operation(event.operation_id, event.operation_part ?? 0, edited);
    return known === 'seen' || (known === 'own' && 'row_deleted' in event);
  }

  /** Whether this device changed what a server event shows since (see supersededByOwnChanges). */
  private supersedes(event: ServerEvent): boolean {
    return supersededByOwnChanges(event, this.sent, Date.now() - OWN_ECHO_WINDOW_MS, this.lastQueue);
  }

  /** Changes that left the queue since it was last seen were sent, except the refused ones. */
  private noteSentChanges(): void {
    const now = Date.now();
    const queue = this.getQueueSummary();
    const stillQueued = new Set(queue.map((change) => change.id));
    const justSent: SentChange[] = this.lastQueue
      .filter((change) => !stillQueued.has(change.id) && !this.refusedIds.delete(change.id))
      .map((change) => ({ change, sentAt: now }));
    this.lastQueue = queue;
    this.sent = recentSent([...this.sent, ...justSent], now, SENT_MEMORY_LIMIT);
    if (justSent.length > 0) {
      localStore.setSentChanges(recentSent([...localStore.getSentChanges<SentChange>(), ...justSent], now, SENT_MEMORY_STORED_LIMIT));
    }
  }

  /** Changes a copy read at `readAt` may miss: those sent since, then those still queued. */
  private changesSince(readAt: number): QueuedChange[] {
    const sentSince = this.sent.filter((entry) => entry.sentAt >= readAt).map((entry) => entry.change);
    return [...sentSince, ...this.creatingTables.values(), ...this.getQueueSummary()];
  }

  /** This device's changes sent lately (half an hour at most), the latest first; of one cell only its last edit. */
  recentlySynced(): SentChange[] {
    return recentSent(this.sent, Date.now(), SENT_MEMORY_LIMIT).reverse();
  }

  getQueueSummary(): QueuedChange[] {
    return parseSummary<QueuedChange>(this.inner.get_queue_summary(), 'pending changes');
  }

  /** The edits of a history made here that the server does not have yet, as the entries it will log for them. */
  waitingHistory(scope: HistoryScope, reader: HistoryReader): HistoryEntry[] {
    const json = this.inner.waiting_history(scope.tableId, scope.rowId, scope.columnId, scope.who);
    return parseSummary<HistoryEntry>(json, 'edits waiting to be sent')
      .map((entry) => ({ ...withOwnEmail(entry, reader), waiting: true }));
  }

  /** A page of a history as far as this device knows it: edits sent from here, and those it was shown before. */
  async keptHistory(scope: HistoryScope, reader: HistoryReader, before?: string): Promise<HistoryPage> {
    const json = await this.inner.kept_history(scope.tableId, scope.rowId, scope.columnId, scope.who, before);
    const page = JSON.parse(json) as HistoryPage;
    return { ...page, entries: page.entries.map((entry) => withOwnEmail(entry, reader)) };
  }

  /** The nodes the user opened or edited last in this browser (no table: in any), sent or not, the latest first. */
  async recentlyUsedHere(tableId: string | undefined, limit: number): Promise<UsedNode[]> {
    return JSON.parse(await this.inner.recently_used(tableId, limit)) as UsedNode[];
  }

  /** Keeps a page of the server's history on this device for good. */
  async keepHistory(page: HistoryPage): Promise<void> {
    await this.inner.keep_history(JSON.stringify(page));
  }

  getRejectedChanges(): RejectedChange[] {
    return parseSummary<RejectedChange>(this.inner.get_rejected_summary(), 'refused changes');
  }

  /** Sends a refused change again (it goes to the end of the queue). */
  async retryRejected(id: string): Promise<void> {
    await this.inner.retry_rejected(id);
    this.rejected$.next(this.getRejectedChanges());
  }

  /** Drops a refused change for good. */
  async discardRejected(id: string): Promise<void> {
    await this.inner.discard_rejected(id);
    this.rejected$.next(this.getRejectedChanges());
  }

  triggerFlush(): void {
    logger.debug({ queueLength: this.queueLength }, 'manual sync flush requested');
    this.inner.trigger_flush();
  }

  // ── Mutations ────────────────────────────────────────────────────────────────

  upsertFlag(key: string, color: string):         Promise<void>   { return this.inner.upsert_flag(key, color); }
  deleteFlag(key: string):                         Promise<void>   { return this.inner.delete_flag(key); }

  upsertRemark(
    id: string | null,
    kind: 'note' | 'comment',
    body: string,
    targets: RemarkTarget[],
  ): Promise<string> {
    return this.inner.upsert_remark(id, kind, body, JSON.stringify(targets));
  }

  deleteRemark(id: string):          Promise<void> { return this.inner.delete_remark(id); }
  /** Where this page's pointer and selection are on a node (a board): sent at once, never queued or stored. */
  sendPresence(presence: PresenceData): Promise<void> { return this.inner.send_presence(JSON.stringify(presence)); }
  addHiddenRow(rowId: string):    Promise<void> { return this.inner.add_hidden_row(rowId); }
  removeHiddenRow(rowId: string): Promise<void> { return this.inner.remove_hidden_row(rowId); }
  addHiddenColumn(columnId: string):                Promise<void>   { return this.inner.add_hidden_column(columnId); }
  removeHiddenColumn(columnId: string):             Promise<void>   { return this.inner.remove_hidden_column(columnId); }
  deleteCustomColumn(id: string):                   Promise<void>   { return this.inner.delete_custom_column(id); }

  createCustomColumn(tableId: string, payload: {
    title?: string | null; description?: string | null; expression?: string | null; position_before?: string | null; position_after?: string | null;
    is_group?: boolean; parent_ids?: string[];
    types?: string[]; data_types?: string[]; ref_table_id?: string | null; ref_class_ids?: string[];
    /** The view it was added from when it belongs to a class (that view shows it while queued). */
    view_id?: string;
  }, id?: string): Promise<string> {
    return this.inner.create_custom_column(JSON.stringify({ ...payload, table_id: tableId, id: id ?? null }));
  }

  // ── Reads ────────────────────────────────────────────────────────────────────

  // Keyed by the matching REST path, so these share offline copies with tableApi.

  // Every read shows this device's queued changes on top (see queuedOverlay.ts): nothing seems lost after a reload.
  // `peek…` answers synchronously from this tab's RAM copy (a view opened again paints at once); `cached…` adds
  // IndexedDB (fresh page load); `fetch…` asks the backend (falling back to the offline copy).

  private withChanges<T>(copy: ReadCopy<T> | undefined, overlay: ReadOverlay<T>): T | undefined {
    return copy && overlay(copy.value, this.changesSince(copy.readAt));
  }
  private async readLive<T>(read: ReadSpec<T>): Promise<T> {
    const copy = await readThrough(read.path, read.live);
    return read.overlay(copy.value, this.changesSince(copy.readAt));
  }
  private peekRead<T>(read: ReadSpec<T>): T | undefined {
    return this.withChanges(peekRead<T>(read.path), read.overlay);
  }

  private flagsRead(): ReadSpec<ApiFlag[]> {
    return { path: '/flags', live: async () => JSON.parse(await this.inner.fetch_flags()), overlay: overlayFlags };
  }
  private remarksRead(): ReadSpec<ApiRemark[]> {
    return { path: '/remarks', live: async () => JSON.parse(await this.inner.fetch_remarks()), overlay: overlayRemarks };
  }
  private hiddenRowsRead(): ReadSpec<ApiHiddenRow[]> {
    return { path: '/hidden-rows', live: async () => JSON.parse(await this.inner.fetch_hidden_rows()), overlay: overlayHiddenRows };
  }
  private hiddenColumnsRead(): ReadSpec<ApiHiddenColumn[]> {
    return { path: '/hidden-columns', live: async () => JSON.parse(await this.inner.fetch_hidden_columns()), overlay: overlayHiddenColumns };
  }
  private customColumnsRead(tableId: string): ReadSpec<ApiCustomColumn[]> {
    return {
      path: `/tables/${encodeURIComponent(tableId)}/custom-columns`,
      live: async () => JSON.parse(await this.inner.fetch_custom_columns(tableId)),
      overlay: (columns, queue) => overlayColumns(columns, tableId, queue),
    };
  }
  private dataRowsRead(tableId: string, params: URLSearchParams): ReadSpec<PagedResponse> {
    const NUM_PARAMS = new Set(['page', 'per_page']);
    const query: Record<string, string | number> = {};
    params.forEach((value, key) => { query[key] = NUM_PARAMS.has(key) ? Number(value) : value; });
    return {
      path: `/tables/${encodeURIComponent(tableId)}/data-rows?${params}`,
      live: async () => JSON.parse(await this.inner.fetch_data_rows(tableId, JSON.stringify(query))),
      overlay: (page, queue) => overlayRows(page, tableId, params, queue),
    };
  }

  async fetchFlags(): Promise<ApiFlag[]> { return this.readLive(this.flagsRead()); }
  async fetchRemarks(): Promise<ApiRemark[]> { return this.readLive(this.remarksRead()); }
  async fetchHiddenRows(): Promise<ApiHiddenRow[]> { return this.readLive(this.hiddenRowsRead()); }
  async fetchHiddenColumns(): Promise<ApiHiddenColumn[]> { return this.readLive(this.hiddenColumnsRead()); }
  async fetchCustomColumns(tableId = 'gh_repos'): Promise<ApiCustomColumn[]> { return this.readLive(this.customColumnsRead(tableId)); }
  async fetchDataRows(tableId: string, params: URLSearchParams, _signal?: AbortSignal): Promise<PagedResponse> {
    return this.readLive(this.dataRowsRead(tableId, params));
  }

  /** Flags, hidden columns/rows and remarks from RAM, when this tab has read all of them before. */
  peekTableExtras(): TableExtras | undefined {
    const flags = this.peekRead(this.flagsRead());
    const hiddenColumns = this.peekRead(this.hiddenColumnsRead());
    const hiddenRows = this.peekRead(this.hiddenRowsRead());
    const remarks = this.peekRead(this.remarksRead());
    if (!flags || !hiddenColumns || !hiddenRows || !remarks) return undefined;
    return { flags, hiddenColumns, hiddenRows, remarks };
  }
  peekCustomColumns(tableId: string): ApiCustomColumn[] | undefined { return this.peekRead(this.customColumnsRead(tableId)); }
  peekHiddenColumns(): ApiHiddenColumn[] | undefined { return this.peekRead(this.hiddenColumnsRead()); }
  private async cachedReadOf<T>(read: ReadSpec<T>): Promise<T | undefined> {
    return this.withChanges(await cachedRead<T>(read.path), read.overlay);
  }
  /** Like peekTableExtras, from this device's copies (RAM, else IndexedDB): for a fresh page load. */
  async cachedTableExtras(): Promise<TableExtras | undefined> {
    const [flags, hiddenColumns, hiddenRows, remarks] = await Promise.all([
      this.cachedReadOf(this.flagsRead()),
      this.cachedReadOf(this.hiddenColumnsRead()),
      this.cachedReadOf(this.hiddenRowsRead()),
      this.cachedReadOf(this.remarksRead()),
    ]);
    if (!flags || !hiddenColumns || !hiddenRows || !remarks) return undefined;
    return { flags, hiddenColumns, hiddenRows, remarks };
  }
  cachedCustomColumns(tableId: string): Promise<ApiCustomColumn[] | undefined> { return this.cachedReadOf(this.customColumnsRead(tableId)); }
  peekDataRows(tableId: string, params: URLSearchParams): PagedResponse | undefined { return this.peekRead(this.dataRowsRead(tableId, params)); }
  cachedDataRows(tableId: string, params: URLSearchParams): Promise<PagedResponse | undefined> {
    return this.cachedReadOf(this.dataRowsRead(tableId, params));
  }

  // ── Table CRUD ────────────────────────────────────────────────────────────────

  private tablesRead(): ReadSpec<import('../types/table').ApiTable[]> {
    return { path: '/tables', live: async () => JSON.parse(await this.inner.fetch_tables()), overlay: overlayTables };
  }
  async fetchTables(): Promise<import('../types/table').ApiTable[]> { return this.readLive(this.tablesRead()); }
  peekTables(): import('../types/table').ApiTable[] | undefined { return this.peekRead(this.tablesRead()); }
  cachedTables(): Promise<import('../types/table').ApiTable[] | undefined> { return this.cachedReadOf(this.tablesRead()); }
  /** Which classes may be children of this view's nodes (null: its own classes); one queued field. */
  setViewChildClasses(viewId: string, classIds: string[] | null): Promise<void> {
    return this.upsertCellValue(viewId, 'child_class_ids', classIds, 'tables');
  }
  /** Which classes the view's items are (the first: what a new item gets); one queued field. */
  setViewClasses(viewId: string, classIds: string[]): Promise<void> {
    return this.upsertCellValue(viewId, 'class_ids', classIds, 'tables');
  }
  /** The validation rule of one column or row of a view (null: none); one queued field. */
  setViewRule(viewId: string, scope: RuleScope, targetId: string, rule: string | null): Promise<void> {
    return this.upsertCellValue(viewId, viewRuleField(scope, targetId), rule, 'tables');
  }
  /** One part of a summary of a view (its formula or title; null removes it); one queued field. */
  setViewSummary(viewId: string, summaryId: string, part: SummaryPart, value: string | null): Promise<void> {
    return this.upsertCellValue(viewId, viewSummaryField(summaryId, part), value, 'tables');
  }
  /** A view's setting of one column (services/viewColumnOptions.ts: color rules, number format; null removes it); one queued field. */
  setViewColumnOption(viewId: string, key: ColumnOptionKey, columnId: string, text: string | null): Promise<void> {
    return this.upsertCellValue(viewId, columnOptionField(key, columnId), text, 'tables');
  }
  /** Creates a table; lists of tables read meanwhile (e.g. by its page, opened at once) already show it. */
  async createTable(payload: { id: string; title: string; tagline?: string | null; description?: string | null }): Promise<void> {
    const change: QueuedChange = { id: `create-table:${payload.id}`, description: `Create table ${payload.title}`, kind: CREATE_TABLE_KIND, data: { ...payload }, enqueued_at: Date.now() };
    this.creatingTables.set(payload.id, change);
    try {
      await this.inner.create_table(JSON.stringify(payload));
      // Done: reads already on their way may still miss it.
      this.sent.push({ change, sentAt: Date.now() });
    } finally {
      this.creatingTables.delete(payload.id);
    }
  }
  async patchTable(id: string, updates: { title?: string; tagline?: string | null; description?: string | null }): Promise<void> {
    await this.inner.patch_table(id, JSON.stringify(updates));
  }
  async deleteTable(id: string): Promise<void> {
    await this.inner.delete_table(id);
    const queuedDelete: QueuedChange = { id: `delete-table:${id}`, description: `Delete table ${id}`, kind: 'delete_row', data: { table_id: 'tables', row_id: id }, enqueued_at: Date.now() };
    this.sent.push({ change: queuedDelete, sentAt: Date.now() });
  }
  async nukeDb(): Promise<void> {
    await this.inner.nuke_db();
  }
  async nukeUserData(): Promise<void> {
    const res = await backendFetch(`${REST_BASE}/NUKE__USER_DATA`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`NUKE__USER_DATA: HTTP ${res.status}`);
  }

  // ── Row / cell operations ─────────────────────────────────────────────────────
  // Each op is queued at once, in the call (no await before it): ops made one after another stay in that order
  // (a row's create before its placement), or the server meets a placement of a row it doesn't have yet.

  createRow(tableId: string, rowId: string, values: Record<string, unknown> = {}): Promise<void> {
    return refuseVirtualTable(tableId, 'add rows to') ?? this.inner.create_row(tableId, rowId, JSON.stringify(values));
  }
  /** Put a row in the manual order after `afterId` / before `beforeId` (queued; the server computes the key). */
  placeRow(tableId: string, rowId: string, afterId: string, beforeId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'place rows in') ?? this.inner.place_row(tableId, rowId, afterId, beforeId);
  }
  /** Undo a soft delete (queued); the row comes back where it was. */
  restoreRow(tableId: string, rowId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'restore rows in') ?? this.inner.restore_row(tableId, rowId);
  }
  deleteRow(tableId: string, rowId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'delete rows of') ?? this.inner.delete_row(tableId, rowId);
  }
  /** The node was opened at `when` (ISO): its When Last Touched (queued; see services/nodeTouches.ts). */
  touchRow(tableId: string, rowId: string, when: string): Promise<void> {
    return refuseVirtualTable(tableId, 'touch rows of') ?? this.inner.touch_row(tableId, rowId, when);
  }
  /**
   * One cell; queued. `base`: the cell's value when the user started editing it: a text edited meanwhile on
   * another device then gets both edits merged (word by word) instead of one replacing the other.
   */
  upsertCellValue(rowId: string, colId: string, value: unknown, tableId: string, base?: unknown): Promise<void> {
    return refuseVirtualTable(tableId, 'edit cells of') ?? this.inner.upsert_cell_value(tableId, rowId, colId, JSON.stringify(value), base === undefined ? undefined : JSON.stringify(base));
  }
  /** One matrix cell (row × instance); queued. Null deletes it. */
  setMatrixCell(tableId: string, rowId: string, colId: string, instanceId: string, value: unknown): Promise<void> {
    return refuseVirtualTable(tableId, 'edit matrix cells in') ?? this.inner.set_matrix_cell(tableId, rowId, colId, instanceId, JSON.stringify(value ?? null));
  }
  /** Who has access to a node: the server's answer (or its offline copy) with this device's queued changes on top. */
  async fetchNodeSharing(tableId: string, rowId: string): Promise<NodeSharing> {
    const live = await readThrough(sharingPath(tableId, rowId), () => fetchLiveNodeSharing(tableId, rowId));
    return overlayGrants(live.value, tableId, rowId, this.changesSince(live.readAt));
  }
  /** Share a node with a principal at a level ('' stops sharing); queued. A table is row `id` of "tables". */
  async setNodeGrant(tableId: string, rowId: string, principal: string, level: string): Promise<void> {
    await this.inner.set_node_grant(tableId, rowId, principal, level);
  }
  async setColumnFrozen(tableId: string, columnId: string, isFrozen: boolean): Promise<import('../types/table').ApiCustomColumn> {
    return JSON.parse(await this.inner.set_column_frozen(tableId, columnId, isFrozen));
  }
  async setColumnSourcePath(tableId: string, columnId: string, sourcePath: string[] | null): Promise<import('../types/table').ApiCustomColumn> {
    return JSON.parse(await this.inner.set_column_source_path(tableId, columnId, JSON.stringify(sourcePath)));
  }

  async patchColumn(tableId: string, columnId: string, patch: { title?: string | null; source_path?: string[] | null; types?: string[]; data_types?: string[]; is_group?: boolean; parent_ids?: string[]; position_after?: string; position_before?: string }): Promise<import('../types/table').ApiCustomColumn> {
    const res = await backendFetch(`${REST_BASE}/tables/${tableId}/custom-columns/${columnId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error(`patchColumn: HTTP ${res.status}`);
    return res.json();
  }

  // ── Row classes / generic many-to-many relationships ──────────────────────

  private get restBase(): string {
    return REST_BASE;
  }

  peekRowClasses(tableId: string): import('../types/table').RowClass[] | undefined {
    return peekRead<import('../types/table').RowClass[]>(rowClassesPath(tableId))?.value;
  }

  async fetchRowClasses(tableId: string): Promise<import('../types/table').RowClass[]> {
    const path = rowClassesPath(tableId);
    const copy = await readThrough<import('../types/table').RowClass[]>(path, async () => {
      const res = await backendFetch(`${this.restBase}${path}`);
      if (!res.ok) throw new Error(`fetchRowClasses: HTTP ${res.status}`);
      return res.json();
    });
    return copy.value;
  }

  createRowClass(tableId: string, id: string, name: string, color?: string | null): Promise<void> {
    return refuseVirtualTable(tableId, 'create row classes in') ?? this.inner.create_row_class(tableId, id, name, color ?? '');
  }

  deleteRowClass(tableId: string, classId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'delete row classes from') ?? this.inner.delete_row_class(tableId, classId);
  }

  setManyToMany(tableId: string, rowId: string, fieldId: string, itemIds: string[]): Promise<void> {
    return refuseVirtualTable(tableId, 'edit relations in') ?? this.inner.set_many_to_many(tableId, rowId, fieldId, JSON.stringify(itemIds));
  }

  /** Put one item of a relation list (e.g. a child) after `afterId` (else before `beforeId`); queued. */
  placeRelationItem(tableId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'place') ?? this.inner.place_relation_item(tableId, rowId, fieldId, itemId, afterId, beforeId);
  }
  /** Remove one item from a relation list; queued. */
  removeRelationItem(tableId: string, rowId: string, fieldId: string, itemId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'remove') ?? this.inner.remove_relation_item(tableId, rowId, fieldId, itemId);
  }

  /**
   * Moves a column in the column tree (docs/columns-as-nodes.md): from `fromParentId` into `toParentId` (a group
   * column, or the class / view it belongs to), right after `afterId` (if gone: before `beforeId`). Queued like
   * any move, so it is kept on this device first and works offline.
   */
  moveColumn(columnId: string, fromParentId: string, toParentId: string, afterId: string, beforeId: string): Promise<void> {
    return this.moveRelationItem(COLUMNS_SCOPE, fromParentId, toParentId, PARENT_CHILD_FIELD, columnId, afterId, beforeId);
  }

  /**
   * One setting of a column (Full Name, Description, Formula, Type…): that cell of the column node, queued like
   * any cell (kept on this device first, works offline; the later edit wins). The column stays where it is.
   */
  setColumnSetting(columnId: string, setting: ColumnSetting, value: unknown): Promise<void> {
    return this.inner.upsert_cell_value(COLUMNS_SCOPE, columnId, setting, JSON.stringify(columnSettingValue(setting, value)), undefined);
  }

  /** Moves an item from one row's list into another's (between neighbours) as one op. */
  moveRelationItem(tableId: string, fromRowId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void> {
    return refuseVirtualTable(tableId, 'move') ?? this.inner.move_relation_item(tableId, fromRowId, rowId, fieldId, itemId, afterId, beforeId);
  }
  async setRowClasses(tableId: string, rowId: string, classIds: string[]): Promise<void> {
    await this.setManyToMany(tableId, rowId, 'classes', classIds);
  }
}

// ── Module-level singleton ─────────────────────────────────────────────────────

// Each load of this module (page load, development hot reload) checks once that the tab has not leaked clients.
if (typeof window !== 'undefined') {
  setTimeout(() => {
    reloadIfStreamLeaked().catch((error: unknown) => logger.error({ error: String(error) }, 'sync: leak check failed'));
  }, 3_000);
}

export function getSyncClient(): Promise<SyncClient> {
  if (!slot.initPromise) {
    logger.debug('creating sync client singleton');
    slot.initPromise = SyncClient.create().then((client) => { slot.client = client; return client; }, (err) => {
      // Reset so a retry is possible after a transient failure
      slot.initPromise = null;
      logger.error({ err }, 'sync client initialization failed');
      throw err;
    });
  }
  return slot.initPromise;
}

/** The sync client if it is ready (it is after the first view of this tab), else null. */
export function peekSyncClient(): SyncClient | null {
  return slot.client;
}

// ── React hook ────────────────────────────────────────────────────────────────

export { Observable };

/** A virtual table (e.g. the columns setup) is made on the device: a change to it must never be queued for the server. */
function refuseVirtualTable(tableId: string, action: string): Promise<never> | null {
  if (!isVirtualTableId(tableId)) return null;
  return Promise.reject(new Error(`cannot ${action} items in ${tableId}: it is made on this device, not stored`));
}
