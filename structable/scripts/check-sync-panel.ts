/** Checks what the sync panel says about each change: npx tsx scripts/check-sync-panel.ts */
import assert from 'node:assert/strict';
import { shownChangeText, shownQueuedChange, shownRefusedChange, shownSyncedChange, shownUpload, type ChangeNames } from '../services/pendingChanges';
import type { QueuedChange } from '../services/syncClient';
import { changeBetween } from '../utils/textChange';

const names: ChangeNames = { node: (id) => (id === 'n1' ? { full_name: 'Plan', classes: ['task'] } : undefined), columnLabel: (id) => (id === 'notes' ? 'Notes' : undefined), tableTitle: () => undefined };
const edit = (col_id: string, value: unknown, base?: unknown, extra: Partial<QueuedChange> = {}): QueuedChange => ({
  id: `op/patch_cell:${col_id}`, target: `patch_cell:${col_id}`, description: '', kind: 'patch_cell', enqueued_at: 5,
  data: { table_id: 't', row_id: 'n1', col_id, value, ...(base === undefined ? {} : { base }) }, ...extra,
});

// An edit shows its text before and after.
const renamed = shownQueuedChange(edit('full_name', 'Ask "Is this an excuse?"', 'Ask'), names);
assert.deepEqual([shownChangeText(renamed), renamed.edit], ['Rename "Plan"', { before: 'Ask', after: 'Ask "Is this an excuse?"' }]);
assert.equal(shownChangeText(shownQueuedChange(edit('full_name', 'Milk', ''), names)), 'Name "Plan"');
const noted = shownQueuedChange(edit('notes', 'b', 'a'), names);
assert.deepEqual([shownChangeText(noted), noted.edit], ['Edit Notes of "Plan"', { before: 'a', after: 'b' }]);
assert.deepEqual(noted.details?.filter((line) => ['Before', 'After'].includes(line.label)).map((line) => line.value), ['a', 'b']);
// What was there is not known, or the change is not of a text: told in words.
assert.equal(shownChangeText(shownQueuedChange(edit('notes', 'b'), names)), 'Set Notes of "Plan" to "b"');
assert.equal(shownChangeText(shownQueuedChange(edit('when_done', '2026-12-17', null), names)), 'Mark "Plan" complete');
assert.equal(shownQueuedChange(edit('notes', ['a'], []), names).edit, undefined);

// A node is mentioned (shown as a link with its class icons); one added in another table is named by the change itself.
assert.deepEqual([noted.nodes, noted.tableId], [{ n1: { full_name: 'Plan', classes: ['task'] } }, 't']);
const added: QueuedChange = { id: 'a', target: 'create_row:n2', description: '', kind: 'create_row', enqueued_at: 1, data: { table_id: 'u', id: 'n2', values: { full_name: 'Buy <b>milk</b>', classes: ['food'] } } };
assert.deepEqual(shownQueuedChange(added, names).nodes, { n2: { full_name: 'Buy <b>milk</b>', classes: ['food'] } });
assert.equal(shownChangeText(shownQueuedChange({ ...added, data: { id: 'n2', values: {} } }, names)), 'Add a new node (no name yet)');

// Why it waits; where it stands.
assert.equal(shownQueuedChange(edit('notes', 'b', 'a', { last_error: 'no answer' }), names).problem?.reason, 'no answer');
assert.equal(shownQueuedChange(edit('notes', 'b', 'a', { last_error: 'Unknown: js api error: TypeError: Failed to fetch' }), names).problem?.kind, 'connection');
const status = (details: { label: string; value: string }[] | undefined) => details?.find((line) => line.label === 'Status')?.value ?? '';
const synced = shownSyncedChange({ change: edit('notes', 'b', 'a'), sentAt: 9 }, names);
assert.ok(status(synced.details).startsWith('On the server since'));
assert.equal(synced.timestamp, 9);
assert.equal(shownRefusedChange({ ...edit('notes', 'b', 'a'), reason: 'no', rejected_at: 7 }, names).reason, 'No');
const upload = shownUpload({ ref: { id: 'f', name: 'cat.png', mime_type: 'image/png', size_bytes: 0 }, since: 1, attempts: 2, problem: 'HTTP 500' });
assert.deepEqual([upload.description, upload.problem?.reason, status(upload.details)], ['Upload "cat.png"', 'HTTP 500', 'Trying again (2 failed attempts so far)']);

// Only the words that differ, with some text around; an edit at the end of a long text is seen.
assert.deepEqual(changeBetween('one two three', 'one 2 three'), { lead: 'one ', removed: 'two', added: '2', trail: ' three' });
assert.deepEqual(changeBetween('a a', 'a a a'), { lead: 'a a', removed: '', added: ' a', trail: '' });
const long = 'word '.repeat(60);
const atEnd = changeBetween(`${long}old`, `${long}new`);
assert.deepEqual([atEnd.removed, atEnd.added, atEnd.lead.startsWith('…'), atEnd.lead.length <= 41], ['old', 'new', true, true]);

console.log('sync panel checks passed');
