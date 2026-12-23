/** Checks that a change made here never seems undone by an older read or event: npx tsx scripts/check-queued-overlay.ts */
import assert from 'node:assert/strict';
import { existenceEditedBy, overlayRows } from '../services/queuedOverlay';
import { fetchTablePage } from '../services/pagedRows';
import { fetchAllRows } from '../services/rowTree';
import type { QueuedChange, ServerEvent, SyncClient } from '../services/syncClient';
import type { PagedResponse } from '../types/table';

let count = 0;
const change = (kind: string, data: Record<string, unknown>): QueuedChange => ({ id: `op${++count}`, target: `${kind}:${count}`, description: kind, kind, data, enqueued_at: count });
const remove = (table_id: string, row_id: string) => change('delete_row', { table_id, row_id });
const restore = (table_id: string, row_id: string) => change('restore_row', { table_id, row_id });
const pageOf = (ids: string[], total = ids.length, page = 1): PagedResponse => ({ data: ids.map((id) => ({ id })), total, page, per_page: 200 });
const idsOf = (page: PagedResponse) => page.data.map((row) => row['id']);
const none = new URLSearchParams();

// A deletion hides the node in every view of nodes, not in the registry of tables; undone, it shows again.
assert.deepEqual(idsOf(overlayRows(pageOf(['a', 'b']), 'tasks', none, [remove('tasks', 'a')])), ['b']);
assert.deepEqual(idsOf(overlayRows(pageOf(['a', 'b']), 'tasks', none, [remove('other_view', 'a')])), ['b']);
assert.deepEqual(idsOf(overlayRows(pageOf(['a', 'b']), 'tables', none, [remove('classes', 'a')])), ['a', 'b']);
assert.deepEqual(idsOf(overlayRows(pageOf(['a']), 'tasks', none, [remove('tasks', 'a'), restore('tasks', 'a')])), ['a']);
assert.deepEqual(idsOf(overlayRows(pageOf(['a']), 'tasks', none, [remove('tasks', 'a'), restore('tasks', 'a'), remove('tasks', 'a')])), []);
// A node made in another view is not added to this one.
assert.deepEqual(idsOf(overlayRows(pageOf(['a']), 'tasks', none, [change('create_row', { table_id: 'other_view', id: 'new' })])), ['a']);

// The echo of a creation after the node was deleted (and of a deletion after it was restored) is old news.
const created = { row_created: { table_id: 'tasks', row_id: 'a', row: { id: 'a' } } } as ServerEvent;
const deleted = { row_deleted: { table_id: 'tasks', row_id: 'a' } } as ServerEvent;
assert.equal(existenceEditedBy(created, [remove('tasks', 'a')]), true);
assert.equal(existenceEditedBy(created, [remove('tasks', 'b')]), false);
assert.equal(existenceEditedBy(created, [remove('tasks', 'a'), restore('tasks', 'a')]), false);
assert.equal(existenceEditedBy(deleted, [remove('tasks', 'a'), restore('tasks', 'a')]), true);
assert.equal(existenceEditedBy(deleted, [remove('tasks', 'a')]), false);

// A node of the first page deleted while the second page is on its way does not come back with the whole list.
const ids = Array.from({ length: 300 }, (_, index) => `n${index}`);
function clientDeletingMeanwhile(): SyncClient {
  const changes: QueuedChange[] = [];
  const serverPage = (params: URLSearchParams) => {
    const page = Number(params.get('page'));
    return pageOf(ids.slice((page - 1) * 200, page * 200), ids.length, page);
  };
  const read = (tableId: string, params: URLSearchParams) => overlayRows(serverPage(params), tableId, params, changes);
  return {
    fetchDataRows: async (tableId: string, params: URLSearchParams) => {
      const answer = read(tableId, params);
      if (params.get('page') === '1') changes.push(remove(tableId, 'n5'));
      return answer;
    },
    peekDataRows: read,
  } as unknown as SyncClient;
}

async function checkPagedReads(): Promise<void> {
  const whole = await fetchAllRows(clientDeletingMeanwhile(), 'tasks');
  assert.equal(whole.length, 299);
  assert.ok(!whole.some((row) => row['id'] === 'n5'));
  const client = clientDeletingMeanwhile();
  const page = await fetchTablePage((params) => client.fetchDataRows('tasks', params), (params) => client.peekDataRows('tasks', params), none, 1, 400);
  assert.equal(page.data.length, 299);
}

checkPagedReads().then(() => console.log('queued overlay: all checks pass'), (error) => { console.error(error); process.exit(1); });
