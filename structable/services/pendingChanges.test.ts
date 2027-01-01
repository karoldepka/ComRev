import { describe, expect, it } from 'vitest';
import { deletedNodeOf, queuedChangeText, shownQueuedChange, type ChangeNames } from './pendingChanges';
import type { QueuedChange, RejectedChange } from './syncClient';

const refused = (reason: string, data: Record<string, unknown>): RejectedChange => ({
  id: 'op1', target: 'set_cell', description: '', enqueued_at: 0, kind: 'set_cell', data, reason, rejected_at: 0,
});

describe('deletedNodeOf', () => {
  it('names the deleted node a change was refused for, in its table', () => {
    const change = refused('node abc_1 was deleted (on another device?): restore it from the recycle bin to apply this change', { table_id: 'board', row_id: 'abc_1' });
    expect(deletedNodeOf(change)).toEqual({ tableId: 'board', rowId: 'abc_1' });
  });

  it('is none for other refusals, or without the table', () => {
    expect(deletedNodeOf(refused('column setting required must be true or false', { table_id: 't' }))).toBeUndefined();
    expect(deletedNodeOf(refused('node x was deleted', {}))).toBeUndefined();
  });
});

describe('why a change is not on the server yet', () => {
  const names: ChangeNames = { node: () => undefined, columnLabel: () => undefined, tableTitle: () => undefined };
  const waiting = (lastError: string | null) => shownQueuedChange({
    id: 'op', target: '', description: '', enqueued_at: 0, kind: 'patch_cell', data: { table_id: 't', row_id: 'n', col_id: 'notes', value: 'x' }, last_error: lastError,
  } as QueuedChange, names);

  it('is told in plain words, the browser’s own only in the details', () => {
    const { problem, details } = waiting('Unknown: js api error: TypeError: Failed to fetch');
    expect(problem).toEqual({ kind: 'connection', reason: 'The server does not answer right now.' });
    expect(details).toContainEqual({ label: 'Last error', value: 'Unknown: js api error: TypeError: Failed to fetch' });
  });

  it('is nothing before a try failed', () => expect(waiting(null).problem).toBeUndefined());
});

describe('changes of a table', () => {
  const names: ChangeNames = {
    node: () => undefined,
    columnLabel: (id) => (id === 'stars' ? 'Stars' : undefined),
    tableTitle: (id) => (id === 'plan' ? 'Plan' : undefined),
  };
  const said = (kind: string, data: Record<string, unknown>) =>
    queuedChangeText({ id: 'op', target: '', description: '', enqueued_at: 0, kind, data: { table_id: 'tables', ...data } } as QueuedChange, names);
  const setCell = (colId: string, value: unknown) => said('patch_cell', { row_id: 'plan', col_id: colId, value });

  it('are told as such, by its name', () => {
    expect(said('create_row', { id: 'new', values: { full_name: 'Trips' } })).toBe('Make the table "Trips"');
    expect(setCell('full_name', 'Plans')).toBe('Rename the table "Plan" to "Plans"');
    expect(said('delete_row', { row_id: 'plan' })).toBe('Delete the table "Plan"');
    expect(said('restore_row', { row_id: 'plan' })).toBe('Restore the table "Plan"');
    expect(said('delete_row', { row_id: 'unknown' })).toBe('Delete the table');
  });

  it('say what a setting is, not how it is stored', () => {
    expect(setCell('column_frozen__stars', true)).toBe('Freeze column Stars');
    expect(setCell('column_frozen__stars', false)).toBe('Unfreeze column Stars');
    expect(setCell('column_color__stars', '{}')).toBe('Set the colors of column Stars');
    expect(setCell('google_sheet', { spreadsheet_id: 'x' })).toBe('Keep the table "Plan" in a Google Sheet');
    expect(setCell('google_sheet', null)).toBe('Stop keeping the table "Plan" in a Google Sheet');
    expect(setCell('class_ids', ['task'])).toBe('Change which classes the table "Plan" shows');
    expect(setCell('child_class_ids', ['task'])).toBe('Change the classes of the sub-items of the table "Plan"');
  });

  it('name the class whose rule changes', () => {
    const rule = (field: string) => said('patch_cell', { table_id: 'classes', row_id: 'plan', col_id: field, value: ['task'] });
    expect(rule('allow_sub_items_class_ids')).toBe('Change what may be under items of the class "Plan"');
    expect(rule('allow_parents_of_class_ids')).toBe('Change what items of the class "Plan" may be under');
  });
});
