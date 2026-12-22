/* tslint:disable */
/* eslint-disable */
/**
 * The `ReadableStreamType` enum.
 *
 * *This API requires the following crate features to be activated: `ReadableStreamType`*
 */

export type ReadableStreamType = "bytes";

export class IntoUnderlyingByteSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableByteStreamController): Promise<any>;
    start(controller: ReadableByteStreamController): void;
    readonly autoAllocateChunkSize: number;
    readonly type: ReadableStreamType;
}

export class IntoUnderlyingSink {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    abort(reason: any): Promise<any>;
    close(): Promise<any>;
    write(chunk: any): Promise<any>;
}

export class IntoUnderlyingSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableStreamDefaultController): Promise<any>;
}

export class SyncClient {
    free(): void;
    [Symbol.dispose](): void;
    add_hidden_column(column_id: string): Promise<any>;
    add_hidden_row(row_id: string): Promise<any>;
    /**
     * Returns Promise<string> — the column id.
     */
    create_custom_column(payload_json: string): Promise<any>;
    /**
     * Create a row (node). Queued like every mutation: stored in IndexedDB first, so it survives being
     * offline and reloads, then sent (retried until the server answers). `values_json` = initial cells.
     */
    create_row(table_id: string, row_id: string, values_json: string): Promise<any>;
    create_row_class(table_id: string, id: string, name: string, color: string): Promise<any>;
    create_table(payload_json: string): Promise<any>;
    delete_custom_column(id: string): Promise<any>;
    delete_flag(key: string): Promise<any>;
    delete_remark(id: string): Promise<any>;
    /**
     * Delete (soft) a row; queued.
     */
    delete_row(table_id: string, row_id: string): Promise<any>;
    delete_row_class(table_id: string, id: string): Promise<any>;
    delete_table(id: string): Promise<any>;
    /**
     * Drops a refused change for good (the user chose to).
     */
    discard_rejected(op_id: string): Promise<any>;
    fetch_custom_columns(table_id: string): Promise<any>;
    fetch_data_rows(table_id: string, params_json: string): Promise<any>;
    fetch_flags(): Promise<any>;
    fetch_hidden_columns(): Promise<any>;
    fetch_hidden_rows(): Promise<any>;
    fetch_remarks(): Promise<any>;
    fetch_tables(): Promise<any>;
    get_queue_summary(): string;
    /**
     * Returns a JSON string: `[{ "id": "…", "description": "…" }, …]`
     * Returns a JSON string: the changes the server refused, `[{ "id", "description", "reason", "rejected_at", "kind", "data" }, …]`.
     */
    get_rejected_summary(): string;
    /**
     * Open IDB, load any persisted ops and start sending them (without waiting for that).
     * Returns a Promise<void>.
     */
    init(): Promise<any>;
    /**
     * Keeps what a page of the server's history (JSON) told the signed-in user, for good.
     */
    keep_history(page_json: string): Promise<any>;
    /**
     * A page of a history (chosen as for `waiting_history`) from the operations kept on this device, as JSON like the
     * server's (`GET /history`). `before`: `next_before` of the page before it.
     */
    kept_history(table_id?: string | null, row_id?: string | null, column_id?: string | null, who?: string | null, before?: string | null): Promise<any>;
    /**
     * Register the event callback without opening the server stream: this client's own events (acks of its
     * ops) still reach it. For a browser tab whose server events come from the one tab holding the stream.
     */
    listen(on_event: Function): void;
    /**
     * Whether this tab knows the operation behind a server event: "own" (made here), "seen" (this event came
     * before) or "new". Asking takes note of the event, so ask once per event. `hlc`: the clock of the edit it is
     * about: what this device does next comes after it, even when its own clock runs behind.
     */
    meet_operation(operation_id: string, part: number, hlc?: string | null): string;
    /**
     * Move one item from one relation list to another (a node to another parent), atomically; queued.
     * Of concurrent moves of the same item the later wins; a move into itself is refused.
     */
    move_relation_item(table_id: string, from_row_id: string, row_id: string, field_id: string, item_id: string, after_id: string, before_id: string): Promise<any>;
    constructor(base_url: string);
    nuke_db(): Promise<any>;
    patch_table(id: string, patch_json: string): Promise<any>;
    /**
     * Put one item of an ordered relation list (e.g. a child) after `after_id` / before `before_id`; queued.
     */
    place_relation_item(table_id: string, row_id: string, field_id: string, item_id: string, after_id: string, before_id: string): Promise<any>;
    /**
     * Put a row in the manual order after `after_id` / before `before_id`; queued (repeated moves collapse).
     */
    place_row(table_id: string, row_id: string, after_id: string, before_id: string): Promise<any>;
    queue_length(): number;
    /**
     * The nodes the signed-in user opened or edited last in this browser (in `table_id`, or anywhere), the latest
     * first, as JSON like the server's (`GET /recently-used`); a node not known here by name comes without one.
     */
    recently_used(table_id: string | null | undefined, limit: number): Promise<any>;
    remove_hidden_column(column_id: string): Promise<any>;
    remove_hidden_row(row_id: string): Promise<any>;
    /**
     * Remove one item from a relation list; queued.
     */
    remove_relation_item(table_id: string, row_id: string, field_id: string, item_id: string): Promise<any>;
    /**
     * Check the device store for changes still to send (another tab's, an earlier session's), then send.
     */
    rescan(): Promise<any>;
    /**
     * Undo a soft delete of a row; queued.
     */
    restore_row(table_id: string, row_id: string): Promise<any>;
    /**
     * Sends a refused change again (queued last, as a new change).
     */
    retry_rejected(op_id: string): Promise<any>;
    /**
     * Tells the others on a node (a board) where this page's pointer and selection are: sent at once, never
     * queued or stored (a lost one is replaced by the next). `presence_json`: session_id, table_id, row_id, name,
     * color, x, y, selected_ids, gone.
     */
    send_presence(presence_json: string): Promise<any>;
    set_column_frozen(table_id: string, column_id: string, is_frozen: boolean): Promise<any>;
    set_column_source_path(table_id: string, column_id: string, path_json: string): Promise<any>;
    set_many_to_many(table_id: string, row_id: string, field_id: string, item_ids_json: string): Promise<any>;
    /**
     * Write one matrix cell (row × instance); queued. A null value deletes it.
     */
    set_matrix_cell(table_id: string, row_id: string, col_id: string, instance_id: string, value_json: string): Promise<any>;
    /**
     * Share a node (table_id "tables" + row_id = a whole table) with a principal at a level; an empty
     * level stops sharing. Queued, so it works offline; the server refuses it without admin access.
     */
    set_node_grant(table_id: string, row_id: string, principal: string, level: string): Promise<any>;
    set_on_error(cb: Function): void;
    set_on_queue_change(cb: Function): void;
    /**
     * Kick off a flush without awaiting it — safe to call from JS event handlers.
     * The signed-in user and their access token (None when signed out); later requests carry it. Does not flush
     * (it may be called before init); the app triggers a flush when the token changes afterwards.
     */
    set_signed_in(user_id?: string | null, token?: string | null): void;
    /**
     * Register an event callback; called with a JSON string for each ServerEvent.
     * Returns a `() => void` unsubscribe function.
     */
    subscribe(on_event: Function): Function;
    /**
     * The row was opened (or worked in) at `when` (RFC 3339): its When Last Touched; queued, a later touch of the
     * same row replacing one still waiting.
     */
    touch_row(table_id: string, row_id: string, when: string): Promise<any>;
    trigger_flush(): void;
    /**
     * Write one cell; queued (repeated edits of the same cell collapse to the latest value). `base_json`: the
     * cell's value when the user started editing, so concurrent edits of a text merge instead of one losing.
     */
    upsert_cell_value(table_id: string, row_id: string, col_id: string, value_json: string, base_json?: string | null): Promise<any>;
    upsert_flag(key: string, color: string): Promise<any>;
    /**
     * Returns Promise<string> — the remark id (either the provided existing_id or a new nanoid).
     */
    upsert_remark(existing_id: any, kind: string, body: string, targets_json: string): Promise<any>;
    /**
     * The changes still waiting here that belong to a history (a cell's, node's, table's, person's, or without any:
     * everything), newest first, as JSON log entries (`history::HistoryEntry`).
     */
    waiting_history(table_id?: string | null, row_id?: string | null, column_id?: string | null, who?: string | null): string;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_syncclient_free: (a: number, b: number) => void;
    readonly syncclient_add_hidden_column: (a: number, b: number, c: number) => any;
    readonly syncclient_add_hidden_row: (a: number, b: number, c: number) => any;
    readonly syncclient_create_custom_column: (a: number, b: number, c: number) => any;
    readonly syncclient_create_row: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => any;
    readonly syncclient_create_row_class: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly syncclient_create_table: (a: number, b: number, c: number) => any;
    readonly syncclient_delete_custom_column: (a: number, b: number, c: number) => any;
    readonly syncclient_delete_flag: (a: number, b: number, c: number) => any;
    readonly syncclient_delete_remark: (a: number, b: number, c: number) => any;
    readonly syncclient_delete_row: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_delete_row_class: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_delete_table: (a: number, b: number, c: number) => any;
    readonly syncclient_discard_rejected: (a: number, b: number, c: number) => any;
    readonly syncclient_fetch_custom_columns: (a: number, b: number, c: number) => any;
    readonly syncclient_fetch_data_rows: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_fetch_flags: (a: number) => any;
    readonly syncclient_fetch_hidden_columns: (a: number) => any;
    readonly syncclient_fetch_hidden_rows: (a: number) => any;
    readonly syncclient_fetch_remarks: (a: number) => any;
    readonly syncclient_fetch_tables: (a: number) => any;
    readonly syncclient_get_queue_summary: (a: number) => [number, number];
    readonly syncclient_get_rejected_summary: (a: number) => [number, number];
    readonly syncclient_init: (a: number) => any;
    readonly syncclient_keep_history: (a: number, b: number, c: number) => any;
    readonly syncclient_kept_history: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => any;
    readonly syncclient_listen: (a: number, b: any) => void;
    readonly syncclient_meet_operation: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly syncclient_move_relation_item: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => any;
    readonly syncclient_new: (a: number, b: number) => number;
    readonly syncclient_nuke_db: (a: number) => any;
    readonly syncclient_patch_table: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_place_relation_item: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => any;
    readonly syncclient_place_row: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly syncclient_queue_length: (a: number) => number;
    readonly syncclient_recently_used: (a: number, b: number, c: number, d: number) => any;
    readonly syncclient_remove_hidden_column: (a: number, b: number, c: number) => any;
    readonly syncclient_remove_hidden_row: (a: number, b: number, c: number) => any;
    readonly syncclient_remove_relation_item: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly syncclient_rescan: (a: number) => any;
    readonly syncclient_restore_row: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_retry_rejected: (a: number, b: number, c: number) => any;
    readonly syncclient_send_presence: (a: number, b: number, c: number) => any;
    readonly syncclient_set_column_frozen: (a: number, b: number, c: number, d: number, e: number, f: number) => any;
    readonly syncclient_set_column_source_path: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => any;
    readonly syncclient_set_many_to_many: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly syncclient_set_matrix_cell: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => any;
    readonly syncclient_set_node_grant: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly syncclient_set_on_error: (a: number, b: any) => void;
    readonly syncclient_set_on_queue_change: (a: number, b: any) => void;
    readonly syncclient_set_signed_in: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly syncclient_subscribe: (a: number, b: any) => any;
    readonly syncclient_touch_row: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => any;
    readonly syncclient_trigger_flush: (a: number) => void;
    readonly syncclient_upsert_cell_value: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => any;
    readonly syncclient_upsert_flag: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly syncclient_upsert_remark: (a: number, b: any, c: number, d: number, e: number, f: number, g: number, h: number) => any;
    readonly syncclient_waiting_history: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly __wbg_intounderlyingbytesource_free: (a: number, b: number) => void;
    readonly intounderlyingbytesource_autoAllocateChunkSize: (a: number) => number;
    readonly intounderlyingbytesource_cancel: (a: number) => void;
    readonly intounderlyingbytesource_pull: (a: number, b: any) => any;
    readonly intounderlyingbytesource_start: (a: number, b: any) => void;
    readonly intounderlyingbytesource_type: (a: number) => number;
    readonly __wbg_intounderlyingsource_free: (a: number, b: number) => void;
    readonly intounderlyingsource_cancel: (a: number) => void;
    readonly intounderlyingsource_pull: (a: number, b: any) => any;
    readonly __wbg_intounderlyingsink_free: (a: number, b: number) => void;
    readonly intounderlyingsink_abort: (a: number, b: any) => any;
    readonly intounderlyingsink_close: (a: number) => any;
    readonly intounderlyingsink_write: (a: number, b: any) => any;
    readonly wasm_bindgen__convert__closures_____invoke__hbeecec0f4f776524: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen__convert__closures_____invoke__h0531559c0ca93e11: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen__convert__closures_____invoke__hab0dd23d867ed9a1: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen__convert__closures_____invoke__h5aca8bfea67682f4: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen__convert__closures_____invoke__hb03734a26f0dbfa7: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen__convert__closures_____invoke__h855767aa5f088e99: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen__convert__closures_____invoke__h1d8ad3d6f57141da: (a: number, b: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
