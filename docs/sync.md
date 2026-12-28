# Sync & offline — design

How Structable keeps every change safe and in sync, top-down: what the user experiences, the
model that makes it true, then client and server internals. The UX rules here are binding (see
the "UX principles" in `CLAUDE.md`); the internals describe the target design. The last section
says what exists today and what is still to build.

---

## 1. What the user experiences

**The promise:** *anything you did is kept, even offline, and the app never claims more than is true.*

1. **Every action is instant.** Typing, adding a node, indenting, completing, reordering: the screen
   changes immediately. Nothing waits for the network; there is no "saving…" spinner on the content.
2. **Saved here first.** An action is written to this device (IndexedDB) the moment it happens. Closing
   the tab, a crash or a reload loses nothing: on reopening, the change is still there and still pending.
3. **One honest status, top-right.** The sync indicator is the only place sync is shown:
   | State | Shown | Means |
   |---|---|---|
   | All synced | quiet dot | every change of this device reached the server |
   | Syncing | "N changes pending" | changes are on their way |
   | Offline | "Offline · N changes saved here" | saved on this device, will sync by themselves |
   | Needs attention | warning colour | a change was refused, or this device cannot store changes |
   It never shows "synced" while anything is pending, and transitions are smoothed (no flicker for
   sub-second round trips: peripheral vision is sensitive to movement).
4. **Click the status to see exactly what is pending**, in words, not ids: *Add "Buy milk"*, *Mark
   "Plan" complete*, *Set Examples of "Smile" to "…"*, with how long ago. An edit of a text shows it
   before and after, with the changed words marked. Files still uploading are listed too, with the reason
   when an upload keeps failing. The number shown is the length of that list; what was synced lately is
   listed apart, below it.
5. **Offline is a normal mode, not an error.** No error toasts for being offline; the app keeps
   working, including after a reload (cached data plus the pending changes laid over it).
6. **Nothing disappears silently.** If the server refuses a change it is not thrown away: it stays in
   the panel with the reason and *Retry* / *Discard* / *Copy*. A filter that hides nodes is named on
   screen. A node deleted elsewhere while you edited it is reported, not overwritten quietly.
7. **Other devices' changes appear live** (a brief highlight, never a jump of the scroll position or
   of the cursor).
8. **Conflicts are shown, not decided silently**: edits of different cells or nodes never conflict; two
   edits of one text merge word by word. When one cell was changed in two ways by devices that did not
   know of each other's change, it shows the later value and stays marked, on every device, until someone
   chooses: the mark (and *N conflicts* above the table) opens History with all the values, who made each
   and when, and *Keep this* / *Use this*. A delete wins over older edits. When a remote edit replaces what
   you see, the cell flashes so you notice.

## 2. Model: everything is an operation

Every user action becomes one or more **operations** (ops). The op log is the source of truth for
changes; tables are the materialised result.

```
Op {
  op_id     nanoid, unique worldwide (idempotency key)
  client_id device/tab that created it
  hlc       hybrid logical clock timestamp (wall clock + counter): total order across devices
  tx_id     groups ops of one user action (one undo step; applied all-or-nothing), or null
  kind      create_row | delete_row | patch_cell | set_relation | upsert_remark | …
  payload   ids are nanoids; values are JSON
}
```

Rules that make it converge (every device ends with the same data, in any delivery order):

| Data | Merge rule |
|---|---|
| Cell `(table, row, column)` | last-writer-wins register ordered by `hlc` (ties: `client_id`) |
| Row create | idempotent by row id (a second create is a no-op) |
| Row delete | tombstone (`when_deleted`); wins over edits with an older `hlc` |
| Manual order (top level) | one *place row after A / before B* op; the server computes the row's fractional `position` key (a table without valid keys gets them once, server-side); a move never rewrites other rows |
| Children of a node | per-child ops, never the whole list: *place item after A / before B* and *remove item*; each assignment has its own fractional `position` key (hex, e.g. `80` < `817f80` < `8180`), so a move writes one key and concurrent edits of other children survive. A place whose anchor moved meanwhile falls back to its other neighbour. |
| Remarks, flags | objects with ids: upsert/delete by id |
| Timestamps | `when_created` = the user's action time (client), earliest wins on repair; `when_last_modified` stamped on any data change |

Ops are **idempotent** (applying one twice changes nothing) and **commutative per key** (order of
delivery does not matter once `hlc` orders them), so retries, duplicates and reordering are safe.

## 3. Client internals (sync_core, Rust → WASM)

Three crates: `sync_model` holds what both ends share (the protocol, operation ids, clocks, sharing rules, conflicts,
history, text merging; with the `server` feature also the gRPC service), `sync_core` is the browser client (WASM;
IndexedDB queue, flushing, the stream), `backend_rs` the server (stores, REST, the gRPC service from `sync_model`).

**Write path (per action):**
1. Build the op(s) with a new `op_id`, the next `hlc`, a `tx_id` for multi-op actions.
2. **Persist** to the IndexedDB queue (write-ahead) and apply optimistically to the in-memory view. Persisted means
   that the whole transaction is on the disk (`durability: strict`); one the browser took back (no room, say) is a
   failure. What this device can't store stays in memory, is sent all the same, and is tried again every 15 s; until
   then the status says "N changes only in this tab" and why, before anything else. A storage that does not answer
   holds a change back for 2 s at most; after 10 s without an answer it is left alone for 30 s.
3. **Coalesce** while queued: a newer op with the same logical key (same cell, same relation, same
   hidden column…) replaces the queued one made in the same tab, so a burst of typing sends one write,
   and takes over its record on the device. An op whose sending has begun even once is never replaced:
   the server may have it or not, so it is sent until answered, and the next edit is a record of its own
   that starts from its value (`base`). An answer removes only the exact operation it confirms. When the
   server refuses an op, the edit after it starts where the refused one did.
4. **Flush** in FIFO order (per-client order keeps "create node" before "edit node"), as **batches**
   (`ApplyOps`: up to 64 ops or 512 KB per request) to cut round trips. The server does them in order and answers each
   as soon as it is done, on one stream; the first it cannot do now ends the stream, and that one and those after it are
   sent again. A batch starts with one op and doubles while all goes well, so a device without a connection marks only
   its first op as "the server may have it". Two edits of one cell never share a batch: if the first is refused, the
   second starts from what the server has instead.

**Retry:** network/server errors → exponential backoff 1 s, 2 s, 4 s … 30 s with jitter, forever.
Flush immediately on `online`, on tab focus/visibility, and when the subscription reconnects.

**Refusals:** a definite refusal (validation, permission) moves the op to a *rejected* store in
IndexedDB, never deletes it; the panel offers Retry / Discard / Copy.

**One flusher per browser:** tabs share one IndexedDB queue; a Web Lock (`navigator.locks`) elects the
tab that flushes; a BroadcastChannel tells other tabs about queue changes and server events.

**One stream per browser:** the tab that holds a Web Lock has the server's event stream and passes the events on. The
server says something at least every 20 s, so after 50 s of silence the stream counts as lost and is opened again (after
25 s when the user comes back to the page). A tab that hears nothing from the holder either (the browser froze it) takes
the lock from it. Whatever may have passed unheard is read again, and until the server is heard the status says "Not
connected", never "synced".

**Read path:** server snapshots are cached in IndexedDB (`offlineReads`); every read returns
*cached snapshot + pending ops replayed on top* (the same apply function as optimistic updates),
so a reload while offline still shows the user's unsynced work.

**Live updates:** a gRPC-Web server stream delivers events. Each event carries `op_id` and the
server's change-feed cursor; the client ignores echoes of its own ops, and after any disconnect asks
for *changes since cursor* so nothing broadcast while away is missed.

## 3b. Snapshot, then operations (decided 2026-12-16)

The device holds as much of the data as it can, and every operation it has ever seen. In order:

1. **Snapshot of what the user asked for.** Opening a table reads the wanted page (or all its rows) and shows it.
   The answer says up to when it is complete (`as_of`, the server's time just before it read).
2. **Operations from then on.** The live stream brings each operation as it is applied. Those applied after `as_of`
   go on top of the snapshot; one the device already has (same `operation_id` and part) changes nothing.
3. **Kept forever.** Each operation is written to the IndexedDB store `operations` and stays there: who, when (`hlc`),
   table / node / column, payload, `origin` (made here / received), `when_received`, `when_applied` (empty: stored, not
   yet applied to the device's copy; after a crash those are applied first). The device's own operations are in the
   queue from the moment they are made and move here when the server accepts them, so History also shows edits that
   are not synced yet, and works offline. Its own IndexedDB database (`structable_operations`), not a store of the
   queue's: adding a store needs a version upgrade, which a tab open on the older version blocks.
4. **Catching up, as peers.** The same question in both directions: *which operations do you have that I lack?*
   Each side describes its log per device (how many operations, and the clock `hlc` of the last one) and sends what
   the other lacks, by the same code in `sync_model`. Nothing depends on the server's own time or sequence numbers, so
   the "server" may be another device one day. Equal last clocks but different counts mean an older one arrived late
   (made offline, refused and sent again): then the ids of that device are compared. Known ids are skipped, so sending
   too much only costs time. Too far behind (more operations than rows): a new snapshot is cheaper.
5. **The rest in the background**, one request at a time, only while nothing the user asked for is loading, and paused as
   soon as something is: the rest of the open table → the tables it refers to → pinned and recently opened tables → all
   other readable tables → older operations, newest first. Each finished part is remembered, so a reload goes on from
   there.

Limits to handle openly: ask the browser for persistent storage (`navigator.storage.persist()`; without it a browser may
clear everything, Safari after 7 days without a visit); storage full: stop the background part and say so in the sync
panel, never drop stored operations silently; data saver / metered connection: steps 1–4 only. All users of one
browser share the one store, as they share nodes (decided 2026-12-17): an operation is in it once, with the users the
server has shown it to (`seen_by`), and is shown to them only; a private note's text only to its readers.

**One history, one code** (`sync_model`, compiled into the server and into the browser): `history.rs` (the log entry:
operation, user, device, time, table, node, column, every node it touched; what an operation touches; which entries a
cell's, node's, table's, person's or global history lists; who may read a private note's text), `conflict.rs` (two edits
of one cell: merged, the later one, or a conflict), `text_merge.rs`, `hlc.rs`, `operations.rs`, `access.rs`. Only
storage differs: Postgres there, IndexedDB here.

**A conflict** is found where an edit meets a value it did not start from: each edit carries its base (what the cell
held when the user started). The values are kept in the row's field `<column>__conflict` (`[{value, hlc}]`), written in
the same transaction as the cell, so they sync, repair and replay like any cell; choosing writes the cell and empties
the field. A device never conflicts with its own earlier edit.

## 4. Server internals (backend_rs + sync_model service)

1. **Receive** a batch; for each op: if `op_id` is already in the ops log, return the stored result
   (idempotent replay).
2. **Validate** (ids, table exists, permissions); a refusal names the reason.
3. **Apply** through `MultiStore`: the op is written to the ops log first, then to every configured
   database; a crash mid-way is replayed at startup; divergence between databases is detected on
   read and repaired (by id, earliest `when_created`, newest `when_last_modified`).
4. **Ack** only after the op is durable in at least one database; per-op results in the batch reply.
5. **Broadcast** the resulting event with its cursor to subscribers.

Efficiency: coalescing and batching on the client, cursors instead of refetching, indexes on every
column, subtree reads for zoomed views, connection-pool caps per database.

**Cell media:** a cell stores a `FileRef` (id, name, MIME type and size); the client keeps the
bytes in IndexedDB while offline or uploading. `PUT /files/:id` retries idempotently, and the
server stores the bytes in the database `files` table. Reads use `GET /files/:id` (including byte
ranges for seeking media). In TreeTable, file cells use the shared media preview for images,
audio, video and PDFs; inline image references use the same zoomable viewer. A picture resized by hand has its width in its
link: `![name|240](files/<id>)`. Other files remain
openable/downloadable.

**Presence (live, never stored):** `SendPresence` carries where someone is on a node, such as a board:
their pointer, selection, name and colour. It can also carry drafts, the elements they are drawing
or moving right now. The server checks that the sender may see the node, sets who sent it, bounds
the sizes, and broadcasts it as a `presence` event. Each subscriber's access is checked and kept for
30 s rather than for every move. Nothing is logged, queued or stored, so offline you simply see
nobody. A draft is shown at once but never saved by the receivers; the sender's stored operations
follow as usual and match it. A page sends at most every 80 ms, re-sends every 15 s, and says
`gone` when it closes. Others drop it after 45 s of silence.

## 5. Verification

Fault-injection tests: offline for hours with hundreds of ops; reload/crash between persist and send;
server crash mid-op (startup replay); duplicate and reordered delivery; two tabs flushing; two devices
editing the same cell / adding children to the same node concurrently; IndexedDB unavailable;
server refusals. Each must end converged, with nothing lost and an honest status.

---

## 5b. CRDTs (spike, 2026-12-05)

`sync_core/src/crdt.rs` (feature `crdt`, off by default; `cargo test --features crdt crdt`) checks Loro, a Rust
CRDT library that also runs in the browser, against our conflict cases. All pass:

- moves of different nodes compose (C › A › B); concurrent moves of one node leave it in one place on every
  device; moves that would make a cycle leave none;
- two devices typing in the same note keep both their words (today the later whole value wins, the other's
  words are lost);
- updates applied in any order, or twice, give the same document: two databases holding the same updates hold
  the same data, so repairing a divergence is "send the updates the other lacks" (4 nodes, 3 moves and a
  note: 725 bytes of updates).

Costs and limits found:

- **Size**: the browser bundle grows from 268 KB to 1.26 MB gzipped (741 KB → 3.3 MB raw, after wasm-opt).
  Load it lazily (a second WASM module fetched when a document is first edited), not in the first page load.
- **One parent per node**: Loro's tree gives a node one place. Our nodes can be listed under several parents;
  with Loro that becomes a primary place plus references (mirrors) elsewhere.
- **Queries**: Postgres stays the indexed, queryable copy (per-column indexes), written from the CRDT state
  by the server; the CRDT updates go into the ops log.

Decision (2026-12-05): text cells merge with a word-level three-way merge on the server
(`sync_model/src/text_merge.rs`), not Loro: our editor is our own contentEditable (Loro's editor bindings are
for ProseMirror), the merge costs 3 KB of WASM instead of 1 MB, and an edit that carries its base (the text
when editing started) is also what a CRDT needs later, so the protocol does not change if we move to one.
Next CRDT candidates: the outline tree (only where one-parent placement fits) and divergence repair by
exchanging updates between the databases. Row fields other than text keep the
per-cell later-edit-wins rule (`cell_hlc`), which is already what a CRDT register would do.

## 6. Where we are

`- [x]` = live and tested, `- [ ]` = not yet.

**The queue on the device**

- [x] Kept in IndexedDB, sent in order, retried forever with back-off (`sync_core`).
- [x] Rows: creating, deleting and cell edits go through the queue (they were direct REST calls, lost offline).
- [x] Coalescing without losing an edit: one whose sending began is never replaced, also between two attempts, after a
      reload or in another tab (`sync_core/src/enqueue.rs`, `Stage` in `queued_op.rs`).
- [x] What one action changes is on the queue at once (several nodes moved, a column group taken apart): the page can be
      closed right after, also offline. A node moved back and forth before anything was sent ends up in one place.
- [x] Refused changes are kept on the device (IndexedDB `rejected` store) and listed in the sync panel with Retry, Copy
      and Discard.
- [x] Changes queued before IndexedDB opened are stored then, after the older ones.
- [x] A change this device could not store is told where people look (the status, its panel, a message), stored as soon
      as that works again, and sent either way; storage that hangs or is full included.
- [x] A slow storage holds a change back for 2 s at most, then it is sent while it is still being stored. The message
      comes only for changes that stay in this tab only (3 s), not for those the server has a moment later, and not
      because the computer slept while something was being stored.
- [x] The slideshow shows the sync status too; in focus mode only when a change was refused or is in this tab only.
- [x] Sent at once when the browser comes online and when the tab becomes visible or hidden.
- [x] Sent at once when the window gets the focus.
- [ ] One flusher per browser (Web Locks + BroadcastChannel). Today each tab sends the shared queue it loaded;
      operations are idempotent.
- [x] Batched sending (`ApplyOps`).
- [ ] `tx_id`: the operations of one action are grouped.
- [x] Tables (making, renaming, deleting), frozen columns and source paths through the queue: a table made offline opens,
      takes rows and is listed at once, also after a reload.

**The status**

- [x] Pending changes listed in words; offline wording.
- [x] "Needs attention", with how many changes were refused.
- [x] A quick save moves nothing on screen: the status keeps its room, and passing states are a dot and a count.
- [x] No flicker for round trips under a second: a quick save only has the check mark fade for a moment (it is never
      there while a change waits), the count and the spinner come when it takes longer (`components/SyncIndicator.tsx`).
- [x] "Not connected" when the browser is online but the server is not heard.

**Merging**

- [x] String row ids end to end (remark targets, hidden rows).
- [x] `when_created` from the client, `when_last_modified` on every change.
- [x] A new node is last changed and last touched (`when_last_modified`, `when_last_touched`) when it was made: at once on
      screen, and on the server however late it is sent and whatever values it is made with (`finish_row`,
      `backend_rs/src/store/pg/nodes.rs`).
- [x] Hybrid logical clocks on operations (`sync_model/src/hlc.rs`; the server clamps clocks more than 5 min ahead,
      devices observe the server's time).
- [x] Per cell the later edit wins (`cell_hlc` per row); a stale edit is not applied and the winning value is broadcast.
- [x] Text cells: concurrent edits merge word by word (an edit carries its base, the text when editing started;
      `sync_model/src/text_merge.rs`, merged in the row lock in Postgres; the same words changed on both: later wins
      there; both inserted at one place: both kept).
- [x] A move is one operation (`move_relation_item`): atomic, the later move of the same node wins (its entry keeps
      `moved_hlc` + `came_from`); moves into its own subtree or into a deleted node are refused.
- [x] Children are placed and removed one by one, never as a whole list (`place_relation_item` /
      `remove_relation_item`; whole `parent_child` lists only add).
- [x] Refusals (deleted node, cycle, invalid JSON, missing reference) are answered at once as `ok:false`, not retried.
- [x] Integration tests of the corner cases (`backend_rs/src/store/tests_sync.rs`).

**The server and its databases**

- [x] Operations log, replay after a crash, repair of differences between the databases.
- [x] Rows that differ between databases: values compared cell by cell, on every read that both answer; each differing
      cell goes to the database with the later `cell_hlc`, written there with that clock
      (`backend_rs/src/store/row_repair.rs`). A cell's value is taken from the same read as its clock
      (`row_sync_states`), not from the page read just before: a write landing in between once made a stale value look
      like the later edit and undo it. Cells without clocks follow the row edited last. A row deleted in one database
      and live in the other: the later of the delete and the live copy's last change (a restore counts) wins. Built-in
      fields (`position`, `when_deleted`, …) are never stored as, nor read from, custom values.
- [ ] Relation lists that differ (a removal or move that reached one database only; by `moved_hlc`).
- [x] Operations left pending are replayed while the server runs, not only at its start (every 5 min, only for a
      database that failed to take some, so that a sleeping one is not woken).
- [ ] A sweep in the background that does not wait for reads.

**Reading and live updates**

- [x] Every read (rows, columns, hidden rows and columns, remarks, flags) shows the queued changes on top, moves and
      restores included (`services/queuedOverlay.ts`).
- [x] The app opens with no network (`public/sw.js`, production builds: pages network-first with a 4 s fallback, hashed
      assets cache-first).
- [x] Every table and whiteboard opens offline, also one whose address was never visited here: all addresses are one
      page (`components/PageAtAddress.tsx`), and going between them asks the server for no page (`services/goTo.ts`).
- [x] One server event stream per browser (the holder of a Web Lock relays on a BroadcastChannel;
      `services/sharedEventStream.ts`).
- [x] Older values do not come back: a cell event carries the clock of its edit, and one older than this device's queued
      edit of that cell is not shown (`olderThanQueued`, `services/queuedOverlay.ts`; cells and matrix cells).
- [x] Operation ids: each operation has a random `operation_id`, the same in the device's queue, the server's log and
      the events it causes. A page skips events it already showed and the deletions it made itself; the server answers
      an operation sent again from memory, without applying or announcing it twice (`sync_model/src/operations.rs`).
- [x] A live stream that went silent is noticed and opened again; another tab takes it over from one the browser froze
      (`services/tabLeader.ts`, `services/liveness.ts`).
- [x] Flags, remarks, hidden rows and hidden columns changed elsewhere show at once too (`services/liveExtras.ts`).
- [x] What others change while a page's own read is on its way stays: the changes heard since the read was asked for are
      laid over its answer, as this device's own are (`services/heardChanges.ts`). An answer takes seconds when much is
      read at once; it used to undo what the page had just shown, until the next read.
- [x] A page in the background reads again only when it is looked at (`services/whenSeen.ts`), so that many open tabs do
      not all read at once whenever the connection comes back.
- [x] A read that gets no answer is given up after 45 s (`read_within`, `sync_core/src/transport.rs`): on a connection
      that died silently it used to wait for minutes, the rows and columns with it.
- [x] Where the server did not answer and a copy kept here is shown instead, it is asked again until it does, then the
      page shows what it says (`services/missedReads.ts`); until then the status says "Updating…". One read lost to a
      change of networks, or to a sign-in that ran out while the computer slept, used to leave the old copy on screen
      for good, under a status that said all was well.
- [ ] The server's sign of life does not wait for its database, so that a slow one does not look like a lost
      connection. *Built and tested (`sync_model/src/service/listen.rs`); works from the next update of the server on.*
- [ ] A lost connection is noticed within 25 s. *The server's sign of life comes every 10 s from its next update on; then
      the app may wait less (`SILENCE_MS`).*
- [x] Someone's cursor in a table or on a whiteboard goes at once when they close the page, not after 45 s (the last
      message is sent with `keepalive`, `sync_core/src/transport.rs`).
- [ ] `ListOperations(since)` on the server, and `as_of` on reads (section 3b, steps 1, 2).
- [ ] Catching up: operations made elsewhere while the page was away reach the device (replaces `resync`; step 4).
- [ ] The rest fetched in the background (step 5).

**History and undo**

- [x] Every logged operation records who, when, the table, node, column and every node it touched (`operations_log`,
      `ops_log::edit_targets`); `GET /tables/:id/history` (table, `row_id`: node, `+column_id`: cell, `who`: person) and
      `GET /history`; the text of private notes only for their readers. History opens from the cell and node menus and
      the table footer. An edit sent again (a retry, another tab) is logged once: its log id is its `operation_id`.
- [x] Edits made on this device and not synced yet are listed too, marked, as the entries the server will log for them
      (same id; `sync_core::history::waiting_entry`), also offline.
- [x] Operations are kept on the device forever (section 3b, step 3; `sync_core/src/kept_operations.rs`): its own when
      the server accepts them, others' from each history page read. History opens at once from them, then the server's
      answer takes their place; offline it says that changes made elsewhere may be missing. The browser is asked not to
      clear the site's storage (`services/persistentStorage.ts`, at the first change, at most once in 30 days).
- [x] Undo / redo (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z, touch toolbar), per table and tab: cell edits, renames, moves, indents,
      reorders, adding, pasting, deleting, completing. Each undo is a new edit (queued, synced, in the history), so
      others' edits made meanwhile stay; a move is undone as an explicit move (`placeAsIn`), not from this device's
      possibly lagging copy of the lists (`services/undoHistory.ts`).
- [x] Undo / redo of column changes too, in the table and on its Columns page: adding, deleting (it comes back at its
      place with its settings and values), properties, moving, grouping, ungrouping; a file's import with its new columns
      is one step. As long as the page is open, like every undo (`components/tree-table/useColumnEdits.ts`).

**For one person with many tabs** (asked for on 2026-12-28, for later: for now there is one user)

- [ ] A read is made once per browser: tabs that want the same thing at the same time share the answer (as they share the
      event stream). Today each open tab reads its rows, columns, remarks and flags itself, dozens of reads at once.
- [ ] One request brings all that a page needs to open (rows, columns, classes, remarks, flags, what is hidden).
- [ ] A page opened again asks only for what changed since its copy (`as_of`, section 3b), not for everything.
- [ ] Who may see what is not worked out anew for every read while one person owns everything.
- [ ] Reading who may see what does not wait for the slower database because of a deleted class that only one of them
      ever had (that made each first read after a quiet while take 1.6 s; the "repair" of its grants, repeated at every
      load, repaired nothing). Built and tested; works from the next update of the server on.
