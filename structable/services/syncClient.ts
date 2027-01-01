// Thin TypeScript wrapper around the Rust/WASM SyncClient.
//
// Exposes:
//   - `events$`      — Observable<ServerEvent> from the gRPC Subscribe stream
//   - `queueLength$` — BehaviorSubject<number> that tracks pending upload count
//   - Mutation methods matching the tableApi.ts interface (for easy migration)
//
// The WASM module is loaded lazily on first call to `getSyncClient()`.
// Once loaded it is a singleton; safe to call from multiple components.

import { BehaviorSubject, merge, NEVER, Observable, of, Subject } from 'rxjs';
import { debounceTime, filter, first, map, share, shareReplay, takeUntil, throttleTime } from 'rxjs/operators';
import logger from '../utils/logger';
import { isFinalNo } from '../utils/problems';
import { backendFetch, GRPC_BASE, HAS_BACKEND, REST_BASE } from './apiBase';
import { cachedRead, forgetReads, forgetTableReads, peekRead, readFresh, readThrough, tablesWithCopies, type ReadCopy } from './offlineReads';
import { fetchLiveTable, openedTablePath, overlayOpenedTable, type OpenedTable } from './openedTable';
import { knownSession, renewRefusedToken, session$ } from './auth';
import { extraChangedSince } from './liveExtras';
import { liveness } from './liveness';
import { reloadIfStreamLeaked, startSharedServerEvents } from './sharedEventStream';
import { isPlainPage, supersededByOwnChanges, overlayColumns, overlayFlags, overlayGrants, overlayHiddenColumns, overlayHiddenRows, overlayRemarks, overlayRows } from './queuedOverlay';
import { overlayTables, pageOfTables, TABLES_PATH } from './tableList';
import { pageRowsLocally } from './localRowQuery';
import type { UsedNode } from './recentlyUsed';
import { changeHeard } from './heardChanges';
import { MissedReads } from './missedReads';
import { RecentChanges, SentChanges } from './sentChanges';
import { withOwnEmail, type HistoryEntry, type HistoryPage, type HistoryReader, type HistoryScope } from './history';
import { askForPersistentStorage } from './persistentStorage';
import { allows, rowOfFlagKey, whyNotAllowed, whyNotGrant, type Access, type AccessLevel } from './access';
import { hiddenHere, hideHere, isVisitor, showHere } from './hiddenHere';
import { accessOfNode, accessOfTable, forgetAccess, learnMade, learnPage, learnTables, MANAGED_LISTS, OPEN_LISTS, shareUpToOfTable, toldAccessOfNode, toldAccessToManage } from './knownAccess';
import { linksHeader$ } from './links';
import { CLASSES_TABLE_ID } from './hardcodedClasses';
import type { NestingBreach, NestingField, NestingQuestion } from './nesting';
import { emailPrincipal, fetchLiveNodeSharing, PUBLIC_PRINCIPAL, sharingPath, userPrincipal, type GivenAccess, type GrantQuestion, type NodeSharing } from './sharing';
import { GOOGLE_SHEET_FIELD } from './googleSheet';
import { viewRuleField, type ViewRuleScope } from './viewRules';
import { viewSummaryField, type SummaryPart } from './viewSummaries';
import { columnOptionField, frozenField, type ColumnOptionKey } from './viewColumnOptions';
import type { ApiCustomColumn, ApiFlag, ApiHiddenColumn, ApiHiddenRow, ApiRemark, ApiTable, ChildPlace, ColumnSetting, DataRow, GoogleSheetLink, PagedResponse } from '../types/table';
import { COLUMNS_SCOPE, columnSettingValue, PARENT_CHILD_FIELD } from '../types/table';
import { TABLES_TABLE_ID } from './nodeScope';
import { isVirtualTableId } from './virtualTables';
import { localStore } from './localStore';

// ── Proto-aligned event types (mirrors structable.proto ServerEvent) ──────────

export type FlagData      = { id: string; key: string; color: string };
/** What a remark is about; `table_id`: where it was made ('' row: the table, '' column: the whole row). */
export type RemarkTarget  = { row_id: string; column_id: string; table_id?: string };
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

/** A table to make. `class_ids`: the classes whose items it shows; `child_class_ids`: those allowed below them. */
export type NewTable = {
  id: string;
  title: string;
  tagline?: string | null;
  description?: string | null;
  class_ids?: string[] | null;
  child_class_ids?: string[] | null;
};

/** A change waiting in the local queue (IndexedDB) to reach the server. */
export type QueuedChange = {
  /** This change alone. */
  id: string;
  /** As the events it causes name it (`CausedBy`), and the server's log. */
  operation_id?: string;
  /** What it changes: the same for every edit of one cell. */
  target: string;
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
  /** This device could not store it: it is lost if this tab closes before the server has it. */
  only_here?: boolean;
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
  /** Changes made elsewhere were missed (the live stream broke), or one may see something else now: re-read quietly.
   *  `table_id`: only what that table shows. */
  | { resync: { table_id?: string } }
);

// ── WASM module type (generated by wasm-pack) ──────────────────────────────────

interface WasmSyncClient {
  new (baseUrl: string): WasmSyncClient;
  init(): Promise<void>;
  set_on_queue_change(cb: (count: number) => void): void;
  /** Each change the server took, as JSON (a QueuedChange). */
  set_on_sent(cb: (change: string) => void): void;
  /** The id of each change the server refuses. */
  set_on_refused(cb: (id: string) => void): void;
  /** Why this device can't store changes now, in plain words (undefined: it can). */
  storage_fault(): string | undefined;
  /** This tab's own events, and the server's while their stream is held here. */
  set_on_event(cb: (json: string) => void): void;
  open_event_stream(missed: boolean): void;
  close_event_stream(): void;
  /** The server does not take the access token (set_signed_in): a new one is needed. */
  set_on_token_refused(cb: () => void): void;
  /** Whether this tab knows the operation behind an event; it takes note of the event, so ask once per event. */
  meet_operation(operationId: string, part: number, hlc?: string): 'own' | 'seen' | 'new';
  queue_length(): number;
  /** How many changes made here by someone else wait until they sign in again. */
  others_waiting(): number;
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
  /** What others did in a table closed to whoever is signed in is no longer kept for them. */
  forget_table(tableId: string): Promise<void>;
  retry_rejected(opId: string): Promise<void>;
  discard_rejected(opId: string): Promise<void>;
  /** Who is signed in (nothing: signed out): changes are made and sent, events come and kept histories are read, as them. */
  set_signed_in(userId?: string, token?: string): void;
  /** The links this device has, as their header (services/links.ts). */
  set_links(header: string): void;
  trigger_flush(): void;
  /** Sends and listens for events now, not at the end of a pause: the network may be back. */
  hurry(): void;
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
  nuke_db(): Promise<void>;
  create_row(tableId: string, rowId: string, valuesJson: string, parentId?: string, afterId?: string, beforeId?: string): Promise<void>;
  delete_row(tableId: string, rowId: string): Promise<void>;
  restore_row(tableId: string, rowId: string): Promise<void>;
  touch_row(tableId: string, rowId: string, when: string): Promise<void>;
  place_row(tableId: string, rowId: string, afterId: string, beforeId: string): Promise<void>;
  upsert_cell_value(tableId: string, rowId: string, colId: string, valueJson: string, baseJson?: string): Promise<void>;
  set_matrix_cell(tableId: string, rowId: string, colId: string, instanceId: string, valueJson: string): Promise<void>;
  set_node_grant(tableId: string, rowId: string, principal: string, level: string, shareUpTo: string): Promise<void>;
}

interface WasmModule {
  SyncClient: new (baseUrl: string) => WasmSyncClient;
  /** Why the server would refuse a change of who has access (undefined: it would not). */
  grant_refusal(changeJson: string): string | undefined;
  /** The rule that keeps an item from being under another, as JSON (undefined: none does). */
  nesting_breach(questionJson: string): string | undefined;
}

// ── Singleton plumbing ─────────────────────────────────────────────────────────

/** The relation of the column tree (docs/columns-as-nodes.md). */
/** Of its content (next.config.mjs), so that browsers keep it; in development it changes while the page is open. */
const WASM_ASSET_VERSION = process.env.NODE_ENV === 'development' ? String(Date.now()) : process.env.NEXT_PUBLIC_WASM_VERSION;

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

/** Listeners hear of a changed queue at once, then this often at most while it keeps changing (a big paste, a long queue going out). */
const QUEUE_NOTICE_MS = 50;

/** After the server is heard, or access changed: what is on screen is read first. */
const CLOSED_TABLES_AFTER_MS = 2_000;

/** A change the server has, and when it got there (ms). */
export type SentChange = { change: QueuedChange; sentAt: number };
/** How long after sending a change the server's echo of it may still arrive (the event stream lags the reply). */
const OWN_ECHO_WINDOW_MS = 3_000;

/** A backend read: its REST path (key of the offline copies), the live call, and how queued changes show on it. */
type ReadOverlay<T> = (value: T, queue: QueuedChange[]) => T;
type ReadSpec<T> = {
  path: string;
  live: () => Promise<T>;
  overlay: ReadOverlay<T>;
  /** What it tells of the reader's access (services/knownAccess.ts); `fresh`: just read from the server. */
  learn?: (value: T, fresh: boolean) => void;
  /** Of a table the server does not have yet: nothing but what is in the queue. */
  unsent?: () => T | undefined;
  /** Made of what else this device knows, when the server can't be reached and there is no copy. */
  standIn?: () => ReadCopy<T> | undefined;
};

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
  /** Whether the server can be heard: while it can't, what is on screen may be out of date. */
  readonly isLive$: Observable<boolean>;
  /** What whoever uses the app may open is another now (shared with them, or no longer): what is shown is read again. */
  readonly accessChanged$: Observable<void>;
  /** Changes made elsewhere may have passed unheard: what is shown is read again, quietly. */
  readonly missed$: Observable<void>;
  /** Either of these: a page reads again what it shows. */
  readonly readAgain$: Observable<void>;
  /** Refused changes kept on this device (Retry / Discard in the sync panel). */
  readonly rejected$ = new BehaviorSubject<RejectedChange[]>([]);

  private inner:   WasmSyncClient;
  private destroy$ = new Subject<void>();
  /** The queue as last read; null when it changed since. */
  private queueSummary: QueuedChange[] | null = null;
  /** The refused changes as last told to listeners (JSON). */
  private rejectedSummary = '[]';
  /** What others changed lately, as the server told it: a read asked for before that may lack it. */
  private readonly heard = new RecentChanges();
  private readonly answered$ = new Subject<void>();
  private readonly missedReads = new MissedReads(() => this.answered$.next());
  /** Whether something shown may be an old copy, as the server did not answer when it was read. */
  readonly isBehind$ = this.missedReads.isBehind$;
  private readonly sent = new SentChanges({ read: () => localStore.getSentChanges<SentChange>(), write: (entries) => localStore.setSentChanges(entries) });

  private constructor(inner: WasmSyncClient, events$: Observable<ServerEvent>, isLive$: Observable<boolean>, queueLength$: BehaviorSubject<number>) {
    this.inner       = inner;
    this.events$     = events$;
    this.isLive$     = isLive$;
    this.queueLength$ = queueLength$;
    this.accessChanged$ = events$.pipe(filter(isAboutMyAccess), debounceTime(ACCESS_CHANGES_SETTLE_MS), map(() => undefined), share());
    const resync$ = events$.pipe(filter((event) => 'resync' in event), map(() => undefined));
    this.missed$ = merge(resync$, this.answered$).pipe(debounceTime(ACCESS_CHANGES_SETTLE_MS), share());
    this.readAgain$ = merge(this.accessChanged$, this.answered$.pipe(debounceTime(ACCESS_CHANGES_SETTLE_MS))).pipe(share());
  }

  static async create(): Promise<SyncClient> {
    const wasm = await loadWasm();
    const inner = new wasm.SyncClient(GRPC_BASE);
    const queueLength$ = new BehaviorSubject<number>(inner.queue_length());

    let client: SyncClient | null = null;
    inner.set_on_refused((refusedId) => {
      // Read after this callback: sync_core is still at work in it.
      queueMicrotask(() => {
        const refused = client?.getRejectedChanges().find((change) => change.id === refusedId);
        if (refused) client?.refusals$.next(refused);
      });
    });

    // Server events for this tab's whole life, from the one stream all tabs share.
    const serverEvents$ = new Subject<ServerEvent>();
    // A value older than this device's queued edit of the same cell (e.g. our own previous edit coming back while
    // the next one waits) is not shown: the screen keeps the later edit, which wins on the server too.
    // Judged once per event and shared: the judging remembers the event as seen, so judging it again for each
    // listener would give it to the first listener only (a page listening in several places missed others' changes).
    const events$ = HAS_BACKEND
      ? serverEvents$.pipe(filter((event) => {
          if (!client) return true;
          const known = client.meets(event);
          if (known === 'seen' || (known === 'own' && 'row_deleted' in event)) {
            logger.debug({ event }, 'sync event of an operation this tab made or showed before: not shown again');
            return false;
          }
          const older = client.supersedes(event, known === 'own');
          if (older) logger.debug({ event }, 'sync event older than an edit made here: not shown');
          return !older;
        }), share())
      : NEVER;

    const isLive$ = HAS_BACKEND ? liveness(serverEvents$).pipe(shareReplay({ bufferSize: 1, refCount: true })) : of(true);
    client = new SyncClient(inner, events$, isLive$, queueLength$);
    client.followQueue();
    // Before anyone else listens: whoever reads something again for an event finds it here.
    events$.subscribe((event) => client.hear(event));
    // Before the stream opens and the first change goes out (init): both are as whoever is signed in.
    await client.followSignIn();
    // Without a backend there is nothing to stream.
    if (HAS_BACKEND) {
      startSharedServerEvents(inner, (json: string) => {
        logger.debug({ json }, 'sync event received');
        serverEvents$.next(JSON.parse(json) as ServerEvent);
      });
    }
    await inner.init();
    logger.info({ queueLength: inner.queue_length() }, 'sync client initialized');
    queueLength$.pipe(first((waiting) => waiting > 0)).subscribe(() => { void askForPersistentStorage(); });

    client.tellRejected();
    const heardAgain$ = isLive$.pipe(filter((isLive) => isLive));
    heardAgain$.subscribe(() => client.missedReads.hurry());
    merge(heardAgain$, client.accessChanged$).pipe(debounceTime(CLOSED_TABLES_AFTER_MS)).subscribe(() => {
      client.forgetClosedTables().catch((error: unknown) => logger.warn({ error: String(error) }, 'could not check which tables are still shared'));
    });
    // Who may see what changed: the lists kept whole (remarks, flags, who has access) may name what is no longer
    // shared with whoever uses the app, so their copies go and are read again as them.
    client.accessChanged$.subscribe(() => {
      for (const path of ['/remarks', '/flags', '/sharing']) {
        forgetReads(path).catch((error: unknown) => logger.warn({ error: String(error), path }, 'could not drop an offline copy after access changed'));
      }
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        logger.info('browser online: sending and listening for changes at once');
        inner.hurry();
        client.missedReads.hurry();
      });
      // Back to this tab (e.g. a phone waking up): send what waits now instead of after the retry back-off.
      const backHere = () => {
        inner.hurry();
        client.missedReads.hurry();
        // Another tab may have left changes on the device meanwhile: take those too, then send.
        inner.rescan().catch((error: unknown) => logger.error({ error: String(error) }, 'sync: device queue rescan failed'));
      };
      document.addEventListener('visibilitychange', () => {
        // Hidden: often the last moment before a phone freezes or closes the tab, so send now.
        if (document.visibilityState === 'visible') backHere();
        else { client.triggerFlush(); client.sent.store(); }
      });
      // A window beside others is visible all the time: there it is the focus that tells.
      window.addEventListener('focus', backHere);
    }

    return client;
  }

  /** Keeps what the queue is known by (its length, the refused and the sent changes) up to date with sync_core. */
  private followQueue(): void {
    const changed$ = new Subject<void>();
    this.inner.set_on_queue_change(() => { this.queueSummary = null; changed$.next(); });
    this.inner.set_on_sent((change) => this.sent.add(JSON.parse(change) as QueuedChange));
    changed$.pipe(throttleTime(QUEUE_NOTICE_MS, undefined, { leading: true, trailing: true }), takeUntil(this.destroy$)).subscribe(() => {
      logger.debug({ count: this.queueLength }, 'sync queue changed');
      this.tellRejected();
      this.queueLength$.next(this.queueLength);
    });
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => this.sent.store());
  }

  /**
   * Changes are made and sent, and events come, as whoever is signed in. An access token that has expired is passed on
   * too: the server refuses it until there is a new one, while without any the user's requests would be nobody's.
   */
  private async followSignIn(): Promise<void> {
    this.inner.set_on_token_refused(() => { void renewRefusedToken(); });
    await knownSession();
    let person = session$.value?.user.id;
    session$.pipe(takeUntil(this.destroy$)).subscribe((session) => {
      if (session?.user.id !== person) {
        forgetAccess();
        this.heard.forgetAll();
        this.missedReads.forgetAll();
      }
      person = session?.user.id;
      this.inner.set_signed_in(session?.user.id, session?.access_token);
      if (session) this.triggerFlush();
    });
    linksHeader$().pipe(takeUntil(this.destroy$)).subscribe((header) => { this.inner.set_links(header); });
  }

  /** Tells listeners of the refused changes when there are others than before. */
  private tellRejected(): void {
    const summary = this.inner.get_rejected_summary();
    if (summary === this.rejectedSummary) return;
    this.rejectedSummary = summary;
    this.rejected$.next(this.getRejectedChanges());
  }

  destroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** How many changes of whoever is signed in wait to be sent. */
  get queueLength(): number {
    return this.inner.queue_length();
  }

  /** Why this device can't store changes now, in plain words (null: it can). Those it could not store say so (`only_here`). */
  get storageFault(): string | null {
    return this.inner.storage_fault() ?? null;
  }

  /** How many changes someone else made on this device: they wait until that person signs in here again. */
  get othersWaiting(): number {
    return this.inner.others_waiting();
  }

  /**
   * How this tab knows an event. From one it has 'seen' it has nothing to learn (the change was sent twice, the stream
   * moved to another tab), nor from its 'own' deletion. Other own changes go on: a node may have been made by another
   * part of the page than the one showing it (a timer's period), and the server may have combined a change with someone
   * else's (a merged text, a list of children, a computed place). Asking takes note of it: once per event.
   */
  private meets(event: ServerEvent): 'new' | 'own' | 'seen' {
    if (!event.operation_id) return 'new';
    const edited = 'cell_value' in event ? event.cell_value.hlc : 'matrix_cell' in event ? event.matrix_cell.hlc : undefined;
    return this.inner.meet_operation(event.operation_id, event.operation_part ?? 0, edited);
  }

  private hear(event: ServerEvent): void {
    const change = changeHeard(event);
    if (change) this.heard.add(change);
  }

  /** Whether this device changed what a server event shows since (see supersededByOwnChanges, extraChangedSince). */
  private supersedes(event: ServerEvent, isOwn: boolean): boolean {
    const [sent, waiting] = [this.sent.since(Date.now() - OWN_ECHO_WINDOW_MS), this.getQueueSummary()];
    return supersededByOwnChanges(event, [...sent, ...waiting]) || extraChangedSince(event, isOwn, sent, waiting);
  }

  /** Changes made here that a copy read at `readAt` may miss: those sent since, then those still queued. */
  private ownChangesSince(readAt: number): QueuedChange[] {
    return [...this.sent.since(readAt), ...this.getQueueSummary()];
  }

  /** The same with what the server told of since: in the order they were sent and heard, then those still queued. */
  private changesSince(readAt: number): QueuedChange[] {
    const known = [...this.sent.entriesSince(readAt), ...this.heard.entriesSince(readAt)].sort((one, other) => one.sentAt - other.sentAt);
    return [...known.map((entry) => entry.change), ...this.getQueueSummary()];
  }

  /** The last `count` changes this device sent (in the last half an hour), the latest first; of one cell only its last edit. */
  recentlySynced(count: number): SentChange[] {
    return this.sent.latest(count);
  }

  /** The changes waiting to be sent, in the order they go out. */
  getQueueSummary(): QueuedChange[] {
    this.queueSummary ??= parseSummary<QueuedChange>(this.inner.get_queue_summary(), 'pending changes');
    return this.queueSummary;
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

  /** Sends a refused change again (before a later edit of the same thing, else last). */
  async retryRejected(id: string): Promise<void> {
    await this.inner.retry_rejected(id);
    this.tellRejected();
  }

  /** Drops a refused change for good. */
  async discardRejected(id: string): Promise<void> {
    await this.inner.discard_rejected(id);
    this.tellRejected();
  }

  triggerFlush(): void {
    logger.debug({ queueLength: this.queueLength }, 'manual sync flush requested');
    this.inner.trigger_flush();
  }

  // ── Mutations ────────────────────────────────────────────────────────────────

  /** A flag on a cell or a column header: changing it needs edit access there (`tableId`: where it is shown). */
  upsertFlag(key: string, color: string, tableId?: string): Promise<void> {
    return refuseFlag(key, tableId) ?? this.inner.upsert_flag(key, color);
  }
  deleteFlag(key: string, tableId?: string): Promise<void> {
    return refuseFlag(key, tableId) ?? this.inner.delete_flag(key);
  }

  upsertRemark(
    id: string | null,
    kind: 'note' | 'comment',
    body: string,
    targets: RemarkTarget[],
  ): Promise<string> {
    // A comment needs comment access to what it is about, a note the right to add notes (docs/auth.md §1).
    const needed = kind === 'comment' ? 'comment' : 'note';
    const refused = targets.length === 0
      ? Promise.reject(new Error('A remark needs something it is about.'))
      : targets.map((target) => refuse(target.table_id ?? '', target.row_id ? [target.row_id] : [], 'remark on', needed)
          ?? (target.row_id ? null : refuseTable(target.table_id ?? '', needed))).find((why) => why !== null) ?? null;
    return refused ?? this.inner.upsert_remark(id, kind, body, JSON.stringify(targets));
  }

  deleteRemark(id: string):          Promise<void> { return this.inner.delete_remark(id); }
  /** Where this page's pointer and selection are on a node (a board): sent at once, never queued or stored. */
  /** Who only looks at something does not show themselves there (the server would refuse it). */
  sendPresence(presence: PresenceData): Promise<void> {
    const mayShow = allows(accessOfNode(presence.table_id, presence.row_id), 'comment');
    return mayShow ? this.inner.send_presence(JSON.stringify(presence)) : Promise.resolve();
  }
  /** Hides a row or column for whoever is signed in; `access`: what they may do there (a visitor hides on this device only). */
  async addHiddenRow(rowId: string, access?: Access): Promise<void> {
    if (isVisitor(session$.value === null, access)) hideHere('rows', rowId);
    else await this.inner.add_hidden_row(rowId);
  }
  async removeHiddenRow(rowId: string): Promise<void> {
    if (!showHere('rows', rowId)) await this.inner.remove_hidden_row(rowId);
  }
  async addHiddenColumn(columnId: string, access?: Access): Promise<void> {
    if (isVisitor(session$.value === null, access)) hideHere('columns', columnId);
    else await this.inner.add_hidden_column(columnId);
  }
  async removeHiddenColumn(columnId: string): Promise<void> {
    if (!showHere('columns', columnId)) await this.inner.remove_hidden_column(columnId);
  }
  /** `tableId`: the view it is deleted from, where known. */
  deleteCustomColumn(id: string, tableId?: string): Promise<void> {
    return (tableId ? refuseTable(tableId, 'edit') : null) ?? this.inner.delete_custom_column(id);
  }

  createCustomColumn(tableId: string, payload: {
    title?: string | null; description?: string | null; expression?: string | null; position_before?: string | null; position_after?: string | null;
    is_group?: boolean; parent_ids?: string[];
    types?: string[]; data_types?: string[]; ref_table_id?: string | null; ref_class_ids?: string[];
    /** The view it was added from when it belongs to a class (that view shows it while queued). */
    view_id?: string;
  }, id?: string): Promise<string> {
    // A column is made in the view it was added from (else in what owns it): edit access there, where known.
    const refused = refuseTable(payload.view_id ?? tableId, 'edit');
    return refused ?? this.inner.create_custom_column(JSON.stringify({ ...payload, table_id: tableId, id: id ?? null }));
  }

  // ── Reads ────────────────────────────────────────────────────────────────────

  // Keyed by the matching REST path, so these share offline copies with tableApi.

  // Every read shows the changes it may miss on top (see queuedOverlay.ts): this device's, so that nothing seems lost
  // after a reload, and those the server told of while it was on its way.
  // `peek…` answers synchronously from this tab's RAM copy (a view opened again paints at once); `cached…` adds
  // IndexedDB (fresh page load); `fetch…` asks the backend (falling back to the offline copy).

  private withChanges<T>(copy: ReadCopy<T>, read: ReadSpec<T>): T {
    read.learn?.(copy.value, copy.isLive ?? false);
    return read.overlay(copy.value, this.changesSince(copy.readAt));
  }
  private unsentCopy<T>(read: ReadSpec<T>): ReadCopy<T> | undefined {
    const value = read.unsent?.();
    return value === undefined ? undefined : { value, readAt: 0 };
  }
  private async readLive<T>(read: ReadSpec<T>): Promise<T> {
    return this.withChanges(await this.readOrCopy(read.path, read.live, () => this.unsentCopy(read) ?? read.standIn?.()), read);
  }
  /**
   * The server's answer, else the copy kept here, else what `standIn` makes of what else this device knows. What is
   * shown for want of an answer is asked for again until there is one (missedReads.ts).
   */
  private async readOrCopy<T>(path: string, live: () => Promise<T>, standIn?: () => ReadCopy<T> | undefined): Promise<ReadCopy<T>> {
    const copy = await readThrough(path, live).catch((failure: unknown): ReadCopy<T> => {
      const known = standIn?.();
      if (!known) throw failure;
      logger.info({ path, error: String(failure) }, 'could not be read, and there is no copy: made of what else this device knows');
      return { ...known, failure };
    });
    if (copy.isLive) this.missedReads.answered(path);
    else if (copy.failure !== undefined && !isFinalNo(copy.failure)) this.missedReads.add(path, () => readFresh(path, live));
    return copy;
  }
  private peekRead<T>(read: ReadSpec<T>): T | undefined {
    const copy = peekRead<T>(read.path) ?? this.unsentCopy(read);
    return copy && this.withChanges(copy, read);
  }
  /** Whether the table was made here and the server does not have it yet: all there is in it is in the queue. */
  private waitsHere(tableId: string): boolean {
    return this.getQueueSummary().some(({ kind, data }) => kind === 'create_row' && data['table_id'] === TABLES_TABLE_ID && data['id'] === tableId);
  }

  private flagsRead(): ReadSpec<ApiFlag[]> {
    return { path: '/flags', live: async () => JSON.parse(await this.inner.fetch_flags()), overlay: overlayFlags };
  }
  private remarksRead(): ReadSpec<ApiRemark[]> {
    return { path: '/remarks', live: async () => JSON.parse(await this.inner.fetch_remarks()), overlay: overlayRemarks };
  }
  private hiddenRowsRead(): ReadSpec<ApiHiddenRow[]> {
    return {
      path: '/hidden-rows',
      live: async () => JSON.parse(await this.inner.fetch_hidden_rows()),
      overlay: (hidden, queue) => [...overlayHiddenRows(hidden, queue), ...hiddenHere('rows').map((id) => ({ id: `here:${id}`, row_id: id }))],
    };
  }
  private hiddenColumnsRead(): ReadSpec<ApiHiddenColumn[]> {
    return {
      path: '/hidden-columns',
      live: async () => JSON.parse(await this.inner.fetch_hidden_columns()),
      overlay: (hidden, queue) => [...overlayHiddenColumns(hidden, queue), ...hiddenHere('columns').map((id) => ({ id: `here:${id}`, column_id: id }))],
    };
  }
  private customColumnsRead(tableId: string): ReadSpec<ApiCustomColumn[]> {
    return {
      path: `/tables/${encodeURIComponent(tableId)}/custom-columns`,
      live: async () => JSON.parse(await this.inner.fetch_custom_columns(tableId)),
      overlay: (columns, queue) => overlayColumns(columns, tableId, queue),
      unsent: () => (this.waitsHere(tableId) ? [] : undefined),
      standIn: () => (tableId === TABLES_TABLE_ID ? { value: [], readAt: 0 } : undefined),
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
      learn: (page, fresh) => learnPage(tableId, page, fresh),
      unsent: () => (isPlainPage(params) && this.waitsHere(tableId) ? pageRowsLocally([], params) : undefined),
      standIn: () => {
        const tables = tableId === TABLES_TABLE_ID && isPlainPage(params) ? peekRead<ApiTable[]>(TABLES_PATH) : undefined;
        return tables && { value: pageOfTables(tables.value, params), readAt: tables.readAt };
      },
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
    const copy = await cachedRead<T>(read.path) ?? this.unsentCopy(read);
    return copy && this.withChanges(copy, read);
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
  /** The table's rows that this device made lately (waiting or sent): what there is to show of a table never read. */
  rowsMadeHere(tableId: string): DataRow[] {
    return overlayRows({ data: [], total: 0, page: 1, per_page: 1 }, tableId, new URLSearchParams(), this.ownChangesSince(0)).data;
  }

  // ── Table CRUD ────────────────────────────────────────────────────────────────

  private tablesRead(): ReadSpec<ApiTable[]> {
    return { path: TABLES_PATH, live: async () => JSON.parse(await this.inner.fetch_tables()), overlay: overlayTables, learn: learnTables };
  }
  async fetchTables(): Promise<ApiTable[]> { return this.readLive(this.tablesRead()); }
  peekTables(): ApiTable[] | undefined { return this.peekRead(this.tablesRead()); }
  cachedTables(): Promise<ApiTable[] | undefined> { return this.cachedReadOf(this.tablesRead()); }
  /** A table's name as last read: also of one renamed or deleted here since (to say which it was). */
  tableTitle(tableId: string): string | undefined {
    return peekRead<ApiTable[]>(TABLES_PATH)?.value.find((table) => table.id === tableId)?.title;
  }
  private tableRead(tableId: string): ReadSpec<OpenedTable | null> {
    return {
      path: openedTablePath(tableId),
      live: () => fetchLiveTable(tableId),
      overlay: (table, queue) => overlayOpenedTable(table, tableId, queue),
      learn: (table, fresh) => learnTables([table ?? { id: tableId, my_level: 'none' }], fresh),
    };
  }
  /** One table, also when it is not in the list; null: there is none, or it is not shared with whoever uses the app. */
  async fetchTable(tableId: string): Promise<OpenedTable | null> {
    const table = await this.readLive(this.tableRead(tableId));
    // Not theirs (any more): what this device kept of it goes.
    if (!table) this.forgetTable(tableId);
    return table;
  }
  private forgetTable(tableId: string): void {
    Promise.all([forgetTableReads(tableId), this.inner.forget_table(tableId)])
      .then(() => logger.info({ tableId }, 'closed to whoever uses the app: its offline copies are gone from this device'))
      .catch((error: unknown) => logger.warn({ error: String(error), tableId }, 'could not drop the offline copies of a table no longer shared'));
  }
  /**
   * Tables may close that are not open here now, also while this device was off: what it kept of those goes too. Asked
   * one by one are only those not in the list of tables: opened by a link, or closed.
   */
  private async forgetClosedTables(): Promise<void> {
    const kept = await tablesWithCopies();
    const listed = new Set((await this.fetchTables()).map((table) => table.id));
    for (const tableId of kept) {
      if (!listed.has(tableId) && !OPEN_LISTS.has(tableId) && !isVirtualTableId(tableId)) await this.fetchTable(tableId);
    }
  }
  cachedTable(tableId: string): Promise<OpenedTable | null | undefined> { return this.cachedReadOf(this.tableRead(tableId)); }
  /** Which classes may be children of this view's nodes (null: its own classes); one queued field. */
  setViewChildClasses(viewId: string, classIds: string[] | null): Promise<void> {
    return this.upsertCellValue(viewId, 'child_class_ids', classIds, 'tables');
  }
  /** Which classes the view's items are (the first: what a new item gets); one queued field. */
  setViewClasses(viewId: string, classIds: string[]): Promise<void> {
    return this.upsertCellValue(viewId, 'class_ids', classIds, 'tables');
  }
  /** The validation rule of one column or row of a view (null: none); one queued field. */
  setViewRule(viewId: string, scope: ViewRuleScope, targetId: string, rule: string | null): Promise<void> {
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
  /** The Google Sheet the server keeps this table in (null: none, and the sheet stays as it is); one queued field. */
  setGoogleSheet(viewId: string, link: GoogleSheetLink | null): Promise<void> {
    return this.upsertCellValue(viewId, GOOGLE_SHEET_FIELD, link, TABLES_TABLE_ID);
  }
  /**
   * Makes a table, with its settings (a row of the list of tables): queued, so offline too, and lists of tables show it
   * at once. `class_ids`: whose items it shows (left out: its own new class).
   */
  createTable({ title, id, ...settings }: NewTable): Promise<void> {
    const given = Object.entries(settings).filter(([, value]) => value != null && value !== '');
    const now = new Date().toISOString();
    return this.createRow(TABLES_TABLE_ID, id, { full_name: title, when_created: now, ...Object.fromEntries(given) });
  }
  renameTable(id: string, title: string): Promise<void> {
    return this.upsertCellValue(id, 'full_name', title, TABLES_TABLE_ID);
  }
  /** Into the recycle bin; its items stay. */
  deleteTable(id: string): Promise<void> {
    return this.deleteRow(TABLES_TABLE_ID, id);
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

  /** `under`: the node it is made under, among its children (one operation: it is never there without its parent). */
  createRow(tableId: string, rowId: string, values: Record<string, unknown> = {}, under?: ChildPlace): Promise<void> {
    // At the top level of a table that is not an open list (tables, classes, boards…), adding needs edit access
    // to the table itself; under a node, edit access to that node.
    const refused = under
      ? refuse(under.parentTableId ?? tableId, [under.parentId], 'add rows to')
      : refuseVirtualTable(tableId, 'add rows to') ?? (OPEN_LISTS.has(tableId) ? null : refuseTable(tableId, 'edit'));
    if (refused) return refused;
    learnMade(tableId, rowId, session$.value !== null, under);
    return this.inner.create_row(tableId, rowId, JSON.stringify(values), under?.parentId, under?.afterId, under?.beforeId);
  }
  /** Put a row in the manual order after `afterId` / before `beforeId` (queued; the server computes the key). */
  placeRow(tableId: string, rowId: string, afterId: string, beforeId: string): Promise<void> {
    return refuse(tableId, [rowId], 'place rows in', tableId === TABLES_TABLE_ID ? 'admin' : 'edit') ?? this.inner.place_row(tableId, rowId, afterId, beforeId);
  }
  /** Undo a soft delete (queued); the row comes back where it was. */
  restoreRow(tableId: string, rowId: string): Promise<void> {
    // Bringing back needs what deleting did: edit on a node, managing a table.
    return refuse(tableId, [rowId], 'restore rows in', tableId === TABLES_TABLE_ID ? 'admin' : 'edit') ?? this.inner.restore_row(tableId, rowId);
  }
  deleteRow(tableId: string, rowId: string): Promise<void> {
    return refuse(tableId, [rowId], 'delete rows of', tableId === TABLES_TABLE_ID ? 'admin' : 'edit') ?? this.inner.delete_row(tableId, rowId);
  }
  /** The node was opened at `when` (ISO): its When Last Touched (queued; see services/nodeTouches.ts). Only its editors' count. */
  touchRow(tableId: string, rowId: string, when: string): Promise<void> {
    if (!allows(accessOfNode(tableId, rowId), 'edit')) return Promise.resolve();
    return refuseVirtualTable(tableId, 'touch rows of') ?? this.inner.touch_row(tableId, rowId, when);
  }
  /**
   * One cell; queued. `base`: the cell's value when the user started editing it: a text edited meanwhile on
   * another device then gets both edits merged (word by word) instead of one replacing the other.
   */
  upsertCellValue(rowId: string, colId: string, value: unknown, tableId: string, base?: unknown): Promise<void> {
    return refuse(tableId, [rowId], 'edit cells of') ?? this.inner.upsert_cell_value(tableId, rowId, colId, JSON.stringify(value), base === undefined ? undefined : JSON.stringify(base));
  }
  /** One matrix cell (row × instance); queued. Null deletes it. */
  setMatrixCell(tableId: string, rowId: string, colId: string, instanceId: string, value: unknown): Promise<void> {
    return refuse(tableId, [rowId], 'edit matrix cells in') ?? this.inner.set_matrix_cell(tableId, rowId, colId, instanceId, JSON.stringify(value ?? null));
  }
  /** Who has access to a node: the server's answer (or its offline copy) with this device's queued changes on top. */
  async fetchNodeSharing(tableId: string, rowId: string): Promise<NodeSharing> {
    const live = await this.readOrCopy(sharingPath(tableId, rowId), () => fetchLiveNodeSharing(tableId, rowId));
    return overlayGrants(live.value, tableId, rowId, this.changesSince(live.readAt));
  }
  /** Share a node with a principal (null stops sharing); queued. A table is row `id` of "tables". */
  async setNodeGrant(tableId: string, rowId: string, principal: string, given: GivenAccess | null): Promise<void> {
    const user = session$.value?.user;
    const own = principal === (user ? userPrincipal(user.id) : '') || principal === (user?.email ? emailPrincipal(user.email) : '');
    const shareUpTo = tableId === TABLES_TABLE_ID ? shareUpToOfTable(rowId) : undefined;
    const reason = whyNotGrant(toldAccessOfNode(tableId, rowId), shareUpTo, principal, given, own);
    if (reason) throw new Error(reason);
    await this.inner.set_node_grant(tableId, rowId, principal, given?.level ?? '', given && given.shareUpTo !== 'none' ? given.shareUpTo : '');
  }
  /** Why the server would refuse a change of who has access; null: it would not (the same rule runs here). */
  grantRefusal(change: GrantQuestion): string | null {
    const access = (given: GivenAccess | null) => ({ level: given?.level ?? 'none', share_up_to: given?.shareUpTo ?? 'none' });
    return _wasm?.grant_refusal(JSON.stringify({
      actor: access(change.actor),
      principal: change.principal,
      current: access(change.current),
      wanted: access(change.wanted),
      given_by_actor: change.givenByActor,
      own: change.own,
      another_owner: change.anotherOwner,
    })) ?? null;
  }
  /** The rule of their classes that keeps an item from being under another; null: none does (the server's rule, run here). */
  nestingBreach(question: NestingQuestion): NestingBreach | null {
    const breach = _wasm?.nesting_breach(JSON.stringify(question));
    return breach ? JSON.parse(breach) as NestingBreach : null;
  }
  /** Which classes a class allows under its items, or its items under (none: any); one queued cell of the class. */
  setClassNesting(classId: string, field: NestingField, classIds: string[]): Promise<void> {
    return this.upsertCellValue(classId, field, classIds.length > 0 ? classIds : null, CLASSES_TABLE_ID);
  }
  /** Keeps a column in sight at the left of a view (for everyone), or no longer; one queued cell of the view. */
  setColumnFrozen(viewId: string, columnId: string, isFrozen: boolean): Promise<void> {
    return this.upsertCellValue(viewId, frozenField(columnId), isFrozen, TABLES_TABLE_ID);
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
    const copy = await this.readOrCopy<import('../types/table').RowClass[]>(path, async () => {
      const res = await backendFetch(`${this.restBase}${path}`);
      if (!res.ok) throw new Error(`fetchRowClasses: HTTP ${res.status}`);
      return res.json();
    });
    return copy.value;
  }

  createRowClass(tableId: string, id: string, name: string, color?: string | null): Promise<void> {
    // A class of one's own is made in the open list of classes; in a table, making one needs edit access there.
    const refused = refuseVirtualTable(tableId, 'create row classes in')
      ?? (OPEN_LISTS.has(tableId) ? null : refuseTable(tableId, 'edit'));
    return refused ?? this.inner.create_row_class(tableId, id, name, color ?? '');
  }

  deleteRowClass(tableId: string, classId: string): Promise<void> {
    // Deleting a class is managing it (admin), as deleting a table is.
    return refuseVirtualTable(tableId, 'delete row classes from')
      ?? refuse('classes', [classId], 'delete row classes from', 'admin')
      ?? this.inner.delete_row_class(tableId, classId);
  }

  setManyToMany(tableId: string, rowId: string, fieldId: string, itemIds: string[]): Promise<void> {
    return refuse(tableId, [rowId], 'edit relations in') ?? this.inner.set_many_to_many(tableId, rowId, fieldId, JSON.stringify(itemIds));
  }

  /** Put one item of a relation list (e.g. a child) after `afterId` (else before `beforeId`); queued. */
  placeRelationItem(tableId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void> {
    return refuse(tableId, [rowId], 'place') ?? this.inner.place_relation_item(tableId, rowId, fieldId, itemId, afterId, beforeId);
  }
  /** Remove one item from a relation list; queued. */
  removeRelationItem(tableId: string, rowId: string, fieldId: string, itemId: string): Promise<void> {
    return refuse(tableId, [rowId], 'remove') ?? this.inner.remove_relation_item(tableId, rowId, fieldId, itemId);
  }

  /**
   * Moves a column in the column tree (docs/columns-as-nodes.md): from `fromParentId` ('': its place is not known
   * here) into `toParentId` (a group column, or the class / view it belongs to), right after `afterId` (if gone: before `beforeId`). Queued like
   * any move, so it is kept on this device first and works offline.
   */
  moveColumn(columnId: string, fromParentId: string, toParentId: string, afterId: string, beforeId: string): Promise<void> {
    return this.moveRelationItem(COLUMNS_SCOPE, fromParentId, toParentId, PARENT_CHILD_FIELD, columnId, afterId, beforeId);
  }

  /**
   * One setting of a column (Full Name, Description, Formula, Type…): that cell of the column node, queued like
   * any cell (kept on this device first, works offline; the later edit wins). The column stays where it is.
   */
  /** `tableId`: the view the column is changed from, where known (its columns setup counts as the table). */
  setColumnSetting(columnId: string, setting: ColumnSetting, value: unknown, tableId?: string): Promise<void> {
    const refused = tableId ? refuseTable(tableId, 'edit') : null;
    return refused ?? this.inner.upsert_cell_value(COLUMNS_SCOPE, columnId, setting, JSON.stringify(columnSettingValue(setting, value)), undefined);
  }

  /** Moves an item from one row's list into another's (between neighbours) as one op. */
  moveRelationItem(tableId: string, fromRowId: string, rowId: string, fieldId: string, itemId: string, afterId: string, beforeId: string): Promise<void> {
    return refuse(tableId, [fromRowId, rowId].filter(Boolean), 'move') ?? this.inner.move_relation_item(tableId, fromRowId, rowId, fieldId, itemId, afterId, beforeId);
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

/** Several changes of someone's access come together (a table with those under it): read again once, after the last. */
const ACCESS_CHANGES_SETTLE_MS = 300;

/** Whether what whoever uses the app may open is something else now, or may be (something was missed). */
function isAboutMyAccess(event: ServerEvent): boolean {
  if ('resync' in event) return true;
  // A table was made, brought back or deleted.
  if ('row_created' in event) return event.row_created.table_id === TABLES_TABLE_ID;
  if ('row_deleted' in event) return event.row_deleted.table_id === TABLES_TABLE_ID;
  if (!('node_grant' in event)) return false;
  const user = session$.value?.user;
  const mine = [PUBLIC_PRINCIPAL, ...(user ? [userPrincipal(user.id)] : []), ...(user?.email ? [emailPrincipal(user.email)] : [])];
  return mine.includes(event.node_grant.principal);
}

/** A virtual table (e.g. the columns setup) is made on the device: a change to it must never be queued for the server. */
function refuseVirtualTable(tableId: string, action: string): Promise<never> | null {
  if (!isVirtualTableId(tableId)) return null;
  return Promise.reject(new Error(`cannot ${action} items in ${tableId}: it is made on this device, not stored`));
}

/**
 * Why a change of these rows must not be queued: what is made on this device only, and what the server is known to
 * refuse whoever is signed in (it would only wait among the refused changes). Null: queue it.
 */
function refuse(tableId: string, rowIds: readonly string[], action: string, needed: AccessLevel = 'edit'): Promise<never> | null {
  const told = needed === 'admin' && MANAGED_LISTS.has(tableId) ? toldAccessToManage : toldAccessOfNode;
  const reason = rowIds.map((rowId) => whyNotAllowed(told(tableId, rowId), needed)).find((why) => why !== null);
  return refuseVirtualTable(tableId, action) ?? (reason ? Promise.reject(new Error(reason)) : null);
}

/**
 * Why a change of a whole table must not be queued, where its level is known and does not allow it. An open list
 * (tables, classes, boards…) is everyone's to add their own to, so its level never refuses. Null: queue it.
 */
function refuseTable(tableId: string, needed: AccessLevel): Promise<never> | null {
  if (!tableId || OPEN_LISTS.has(tableId)) return null;
  const reason = whyNotAllowed(accessOfTable(tableId), needed);
  return reason ? Promise.reject(new Error(reason)) : null;
}

/** Why a flag change must not be queued: edit access to its row (a header flag: to the table showing it). */
function refuseFlag(key: string, tableId?: string): Promise<never> | null {
  const rowId = rowOfFlagKey(key);
  if (rowId === null) return tableId ? refuseTable(tableId, 'edit') : null;
  return refuse(tableId ?? '', [rowId], 'flag rows of');
}
