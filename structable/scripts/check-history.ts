/** Checks how a history combines its pages and the edits waiting on this device: npx tsx scripts/check-history.ts */
import assert from 'node:assert/strict';
import { firstPage, nodesOf, withNewestPage, withOlderPage, withOwnEmail, withWaiting, type HistoryEntry, type HistoryPage, type LoadedHistory } from '../services/history';

const edit = (second: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: `e${second}`, op: 'row.patch', when: `2026-12-16T10:00:${String(second).padStart(2, '0')}.000000Z`, who: null, who_email: null,
  table_id: 't', row_id: 'n', column_id: 'note', node_ids: ['n'], payload: {}, ...extra,
});
const page = (seconds: number[], next_before: string | null = null): HistoryPage => ({ entries: seconds.map((second) => edit(second)), nodes: {}, next_before });
const ids = (entries: HistoryEntry[]) => entries.map((entry) => entry.id).join(' ');
const load = (previous: LoadedHistory | null, newest: HistoryPage) => withNewestPage(previous, newest);

// An older page stays when the newest is read again, and the next one is still the one after it.
const twoPages = withOlderPage(load(null, page([6, 5], 'after5')), page([4, 3], 'after3'), false);
assert.equal(ids(twoPages.entries), 'e6 e5 e4 e3');
const readAgain = load(twoPages, page([7, 6], 'after6'));
assert.equal(ids(readAgain.entries), 'e7 e6 e5 e4 e3');
assert.equal(readAgain.nextBefore, 'after3');
// So much happened that the new page does not reach the old ones: no gap is hidden.
const farAhead = load(twoPages, page([20, 19], 'after19'));
assert.equal(ids(farAhead.entries), 'e20 e19');
assert.equal(farAhead.nextBefore, 'after19');

// What this device had gives way to the server's answer, even where they meet: edits made elsewhere may be missing in it.
const kept = firstPage(page([6, 5, 3], 'after3'), true);
const answered = load(kept, page([6, 5, 4], 'after4'));
assert.equal(ids(answered.entries), 'e6 e5 e4');
assert.deepEqual([answered.nextBefore, answered.fromDevice], ['after4', false]);
// An older page from the device: said so, and nothing twice.
const older = withOlderPage(answered, page([4, 2]), true);
assert.equal(ids(older.entries), 'e6 e5 e4 e2');
assert.equal(older.fromDevice, true);
// The reader's own edits carry their email before the server tells it; others' do not.
assert.equal(withOwnEmail(edit(1, { who: 'ana' }), { id: 'ana', email: 'ana@example.com' }).who_email, 'ana@example.com');
assert.equal(withOwnEmail(edit(1, { who: 'bo' }), { id: 'ana', email: 'ana@example.com' }).who_email, null);

// Waiting edits stand where they were made; one the server has meanwhile is listed once, as the server's.
const waiting = [edit(8, { waiting: true }), edit(5, { waiting: true }), edit(2, { waiting: true })];
const combined = withWaiting(page([6, 5, 3]).entries, waiting);
assert.equal(ids(combined), 'e8 e6 e5 e3 e2');
assert.equal(combined[2].waiting, undefined);

// Nodes the server does not know yet are named by this device.
const made = edit(9, { waiting: true, node_ids: ['new', 'n'] });
const names = nodesOf([made], { n: { full_name: 'Old', classes: [] } }, (id) => ({ full_name: `local ${id}`, classes: [] }));
assert.deepEqual([names.new.full_name, names.n.full_name], ['local new', 'Old']);

console.log('history checks passed');
