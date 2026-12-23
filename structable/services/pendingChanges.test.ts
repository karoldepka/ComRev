import { describe, expect, it } from 'vitest';
import { deletedNodeOf } from './pendingChanges';
import type { RejectedChange } from './syncClient';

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
