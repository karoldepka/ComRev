import { describe, expect, it } from 'vitest';
import { overlayColumns, overlayRows, supersededByOwnChanges } from './queuedOverlay';
import type { ApiCustomColumn } from '../types/table';
import type { QueuedChange, ServerEvent } from './syncClient';

const edit = (id: string, value: boolean, hlc: string): QueuedChange => ({
  id, target: 'patch_cell:t:r:done', description: 'edit', enqueued_at: 0, hlc, kind: 'patch_cell',
  data: { table_id: 't', row_id: 'r', col_id: 'done', value },
});
const echo = (value: boolean, hlc: string): ServerEvent =>
  ({ cell_value: { table_id: 't', row_id: 'r', col_id: 'done', value, hlc }, operation_id: `op-${hlc}` });

describe('own echoes of a cell', () => {
  // Quick toggles: yes (hlc 1), no (hlc 2), the second sent just now or still queued; the echo of "yes" arrives last.
  const toggled = [edit('a', true, '1'), edit('b', false, '2')];

  it('drops the echo of an older toggle once there is a newer one', () => {
    expect(supersededByOwnChanges(echo(true, '1'), toggled)).toBe(true);
  });

  it('shows the echo of the newest toggle, and any when nothing newer is known', () => {
    expect(supersededByOwnChanges(echo(false, '2'), toggled)).toBe(false);
    expect(supersededByOwnChanges(echo(true, '1'), [])).toBe(false);
  });
});

describe('a node made under another and not sent yet', () => {
  const made: QueuedChange = {
    id: 'op', target: 'create_row:new', description: '', enqueued_at: 0, kind: 'create_row',
    data: { id: 'new', table_id: 'tasks', values: { full_name: 'New' }, parent_id: 'milk', after_id: 'first' },
  };
  const pageOf = (tableId: string, query = 'page=1&per_page=50') => overlayRows(
    { data: [{ id: 'milk', parent_child: ['first', 'last'] }], total: 1, page: 1, per_page: 50 }, tableId, new URLSearchParams(query), [made],
  );

  it('shows in its place among the children, and as a row of the table it was made in', () => {
    const page = pageOf('tasks');
    expect(page.data.map((row) => row.id)).toEqual(['milk', 'new']);
    expect(page.data[0].parent_child).toEqual(['first', 'new', 'last']);
    expect(page.total).toBe(2);
  });

  it('is among the children in every other table too, without being a row of it', () => {
    const page = pageOf('plan');
    expect(page.data).toEqual([{ id: 'milk', parent_child: ['first', 'new', 'last'] }]);
    expect(pageOf('tasks', 'page=1&q=milk').data.map((row) => row.id)).toEqual(['milk']);
  });

  it('keeps the list of children on screen when an earlier state of it comes back', () => {
    const list = (rowId: string): ServerEvent => ({ many_to_many: { kind: 1, data: { table_id: 'plan', row_id: rowId, field_id: 'parent_child', item_ids: ['first', 'last'] } }, operation_id: 'other' }) as ServerEvent;
    expect(supersededByOwnChanges(list('milk'), [made])).toBe(true);
    expect(supersededByOwnChanges(list('bread'), [made])).toBe(false);
  });
});

describe('a column kept in sight, not sent yet', () => {
  const columns = [{ id: 'stars', is_frozen: false }, { id: 'due', is_frozen: true }] as ApiCustomColumn[];
  const freeze = (viewId: string, columnId: string, value: boolean): QueuedChange => ({
    id: 'op', target: '', description: '', enqueued_at: 0, kind: 'patch_cell',
    data: { table_id: 'tables', row_id: viewId, col_id: `column_frozen__${columnId}`, value },
  });
  const frozenIn = (viewId: string, queue: QueuedChange[]) => overlayColumns(columns, viewId, queue).filter((column) => column.is_frozen).map((column) => column.id);

  it('is so in the view it was set in, not in others', () => {
    const queue = [freeze('plan', 'stars', true), freeze('plan', 'due', false)];
    expect(frozenIn('plan', queue)).toEqual(['stars']);
    expect(frozenIn('repos', queue)).toEqual(['due']);
  });
});
