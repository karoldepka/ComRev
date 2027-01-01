import { describe, expect, it } from 'vitest';
import type { ApiTable } from '../types/table';
import { overlayOpenedTable, type OpenedTable } from './openedTable';
import type { QueuedChange, ServerEvent } from './syncClient';
import { overlayRows } from './queuedOverlay';
import { overlayTables, pageOfTables, tablesAfter } from './tableList';

const table = (id: string, title: string): ApiTable => ({ id, title, tagline: null, description: null });
const listed = [table('plan', 'Plan'), table('repos', 'Repos')];
const change = (kind: string, data: Record<string, unknown>): QueuedChange =>
  ({ id: 'op', target: '', description: '', enqueued_at: 0, kind, data: { table_id: 'tables', ...data } });
const setCell = (tableId: string, colId: string, value: unknown) => change('patch_cell', { row_id: tableId, col_id: colId, value });
const titles = (tables: ApiTable[]) => tables.map(({ title }) => title);

describe('the list of tables with what this device changed', () => {
  it('has a table made here, with its settings, renamed since', () => {
    const made = change('create_row', { id: 'trips', values: { full_name: 'Trips', tagline: 'Where to', class_ids: ['trip'], child_class_ids: ['stop'] } });
    const tables = overlayTables(listed, [made, setCell('trips', 'full_name', 'Journeys')]);
    expect(tables[2]).toEqual({ id: 'trips', title: 'Journeys', tagline: 'Where to', description: null, class_ids: ['trip'], view_options: { child_class_ids: ['stop'] } });
  });

  it('has one made here only once when the server knows it already', () => {
    expect(titles(overlayTables(listed, [change('create_row', { id: 'plan', values: { full_name: 'Plan' } })]))).toEqual(['Plan', 'Repos']);
  });

  it('is without one deleted here, unless it was restored', () => {
    const deleted = change('delete_row', { row_id: 'plan' });
    expect(titles(overlayTables(listed, [deleted]))).toEqual(['Repos']);
    expect(titles(overlayTables(listed, [deleted, change('restore_row', { row_id: 'plan' })]))).toEqual(['Plan', 'Repos']);
  });

  it('has the Google Sheet a table was linked to here, until it is unlinked', () => {
    const link = { spreadsheet_id: 'sheet-1', left_out_column_ids: ['due'] };
    expect(overlayTables(listed, [setCell('plan', 'google_sheet', link)])[0].view_options).toEqual({ google_sheet: link });
    expect(overlayTables(listed, [setCell('plan', 'google_sheet', link), setCell('plan', 'google_sheet', null)])[0].view_options?.google_sheet).toBeUndefined();
  });

  it('leaves the rows of other tables alone', () => {
    expect(overlayTables(listed, [{ ...setCell('plan', 'full_name', 'Else'), data: { table_id: 'plan', row_id: 'plan', col_id: 'full_name', value: 'Else' } }])).toBe(listed);
  });
});

describe('the table of tables, made of the list', () => {
  const params = new URLSearchParams('page=1&per_page=2&sort=full_name:desc');

  it('has them as rows, in the order asked for, a page at a time', () => {
    const page = pageOfTables([...listed, table('a', 'Alpha')], params);
    expect(page.data.map((row) => row['full_name'])).toEqual(['Repos', 'Plan']);
    expect([page.total, page.per_page]).toEqual([3, 2]);
    expect(page.data[0]['classes']).toEqual(['tables']);
  });

  it('shows one made here as a table too', () => {
    const made = change('create_row', { id: 'trips', values: { full_name: 'Trips' } });
    const page = overlayRows(pageOfTables(listed, new URLSearchParams('page=1&per_page=50')), 'tables', new URLSearchParams('page=1&per_page=50'), [made]);
    expect(page.data.map((row) => [row['full_name'], row['classes']])).toContainEqual(['Trips', ['tables']]);
  });
});

describe('a table opened by its address', () => {
  const opened: OpenedTable = { ...table('shared', 'Shared'), registered: true, when_deleted: null };

  it('shows what this device changed in it', () => {
    expect(overlayOpenedTable(opened, 'shared', [setCell('shared', 'full_name', 'Ours')])?.title).toBe('Ours');
  });

  it('stays as it was read when it was deleted here', () => {
    expect(overlayOpenedTable(opened, 'shared', [change('delete_row', { row_id: 'shared' })])).toEqual(opened);
  });
});

describe('the list of tables after a live event', () => {
  const event = (tableId: string, colId: string, value: unknown): ServerEvent =>
    ({ cell_value: { table_id: 'tables', row_id: tableId, col_id: colId, value } });

  it('has the new name or setting', () => {
    expect(titles(tablesAfter(listed, event('repos', 'full_name', 'Projects')))).toEqual(['Plan', 'Projects']);
    expect(tablesAfter(listed, event('plan', 'column_validation__due', '>0'))[0].view_options).toEqual({ column_validations: { due: '>0' } });
  });

  it('is the very same when nothing in it changed', () => {
    expect(tablesAfter(listed, event('plan', 'full_name', 'Plan'))).toBe(listed);
    expect(tablesAfter(listed, event('elsewhere', 'full_name', 'X'))).toBe(listed);
    expect(tablesAfter(listed, event('plan', 'when_last_touched', '2026'))).toBe(listed);
    expect(tablesAfter(listed, { row_deleted: { table_id: 'tables', row_id: 'plan' } })).toBe(listed);
  });
});
