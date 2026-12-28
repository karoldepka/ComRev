import { describe, expect, it } from 'vitest';
import type { PagedResponse } from '../types/table';
import { changeHeard } from './heardChanges';
import { overlayFlags, overlayRemarks, overlayRows } from './queuedOverlay';
import { RecentChanges } from './sentChanges';
import type { ServerEvent } from './syncClient';

const page = (...rows: PagedResponse['data']): PagedResponse => ({ data: rows, total: rows.length, page: 1, per_page: 50 });
const changes = (...events: ServerEvent[]) => events.map(changeHeard).filter((change) => change !== null);
/** The table "tasks" as a read says it that was asked for before the events came. */
const read = (rows: PagedResponse, ...events: ServerEvent[]) => overlayRows(rows, 'tasks', new URLSearchParams(), changes(...events));

const created = (id: string, table_id = 'tasks'): ServerEvent => ({ row_created: { table_id, row_id: id, row: { id, full_name: `made as ${id}`, who_created: 'ana' } } });
const named = (row_id: string, value: string, table_id = 'tasks'): ServerEvent => ({ cell_value: { table_id, row_id, col_id: 'full_name', value } });
const deleted = (row_id: string): ServerEvent => ({ row_deleted: { table_id: 'tasks', row_id } });

describe('a read answered later than the change it lacks', () => {
  it('shows what was made, renamed and deleted elsewhere meanwhile', () => {
    const shown = read(page({ id: 'a', full_name: 'old' }, { id: 'b' }), created('c'), named('a', 'new'), deleted('b'));
    expect(shown.data).toEqual([{ id: 'a', full_name: 'new' }, { id: 'c', full_name: 'made as c', who_created: 'ana', classes: [], parent_child: [] }]);
    expect(shown.total).toBe(2);
  });

  it('is left as it is where it has the change already', () => {
    const rows = page({ id: 'a', full_name: 'new' });
    expect(read(rows, created('a'), named('a', 'new'))).toEqual(rows);
  });

  it('follows a node changed in another table, but does not take in the nodes made there', () => {
    expect(read(page({ id: 'a', full_name: 'old' }), named('a', 'new', 'plans'), created('p', 'plans')).data).toEqual([{ id: 'a', full_name: 'new' }]);
  });

  it('has the children, matrix values, flags and remarks as they are now', () => {
    const shown = read(page({ id: 'a', parent_child: [], scores: { ann: 1 } }),
      { many_to_many: { kind: 0, data: { table_id: 'tasks', row_id: 'a', field_id: 'parent_child', item_ids: ['c'] } } },
      { matrix_cell: { table_id: 'tasks', row_id: 'a', col_id: 'scores', instance_id: 'bob', value: 2 } });
    expect(shown.data).toEqual([{ id: 'a', parent_child: ['c'], scores: { ann: 1, bob: 2 } }]);
    const flag = (kind: 0 | 1, key: string): ServerEvent => ({ flag: { kind, data: { id: key, key, color: 'red' } } });
    expect(overlayFlags([{ id: 'x', key: 'x', color: 'blue' }], changes(flag(0, 'y'), flag(1, 'x'))).map((each) => each.key)).toEqual(['y']);
    const remark: ServerEvent = { remark: { kind: 0, data: { id: 'r', body: 'said', kind: 'comment', is_private: false, user_ids_can_read: [], resolved_at: '', targets: [] } } };
    expect(overlayRemarks([], changes(remark))[0]).toMatchObject({ id: 'r', body: 'said', resolved_at: null });
  });
});

it('of one cell only the last change counts, and a node deleted after it was made is gone', () => {
  const heard = new RecentChanges();
  changes(named('a', 'first'), created('c'), named('a', 'second'), deleted('c')).forEach((change, index) => heard.add(change, 1_000 + index));
  expect(heard.since(0).map((change) => change.data['value'] ?? change.kind)).toEqual(['second', 'delete_row']);
  expect(heard.since(1_003).map((change) => change.kind)).toEqual(['delete_row']);
});

it('tables made or deleted are read again instead: which of them the reader may open, only the server knows', () => {
  expect(changes(created('t', 'tables'), { row_deleted: { table_id: 'tables', row_id: 't' } }, { resync: {} })).toEqual([]);
});
