import { describe, expect, it } from 'vitest';
import { overlayOpenedTable } from './openedTable';
import { linkedThingAt } from './publicAddress';
import type { QueuedChange } from './syncClient';

describe('what an address may open to anyone', () => {
  it.each([
    ['/t/tasks', { tableId: 'tasks', rowId: null }],
    ['/t/tasks/milk', { tableId: 'tasks', rowId: null }],
    ['/t/tasks/columns', { tableId: 'tasks', rowId: null }],
    ['/b/plan', { tableId: 'board', rowId: 'plan' }],
    ['/t/board/plan', { tableId: 'board', rowId: 'plan' }],
  ])('%s', (path, thing) => { expect(linkedThingAt(path, '')).toEqual(thing); });

  it.each(['/', '/tables', '/tables/tasks', '/b', '/t', '/t/board', '/t/classes', '/t/tables', '/tanstack'])('not %s: everyone sees their own there', (path) => {
    expect(linkedThingAt(path, '')).toBeNull();
  });
});

describe('a table opened by its id', () => {
  const made = (values: object): QueuedChange => ({
    id: 'op', target: 'create_row:bug', description: '', enqueued_at: 0, kind: 'create_row', data: { table_id: 'classes', id: 'bug', values },
  });

  it('is there for a class made on this device that the server does not have yet', () => {
    expect(overlayOpenedTable(null, 'bug', [made({ full_name: 'Bug' })])).toMatchObject({ id: 'bug', title: 'Bug', registered: false });
    expect(overlayOpenedTable(null, 'bug', [made({})])?.title).toBe('bug');
  });

  it('is closed otherwise', () => {
    expect(overlayOpenedTable(null, 'other', [made({ full_name: 'Bug' })])).toBeNull();
  });
});
