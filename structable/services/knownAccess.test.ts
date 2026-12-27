import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tableAccess } from '../components/tree-table/useTableAccess';
import { accessOfNode, accessOfTable, forgetAccess, learnMade, learnPage, learnTables, shareUpToOfTable, toldAccessOfNode } from './knownAccess';

vi.mock('sonner', () => ({ toast: { info: vi.fn() } }));

const page = (level: 'none' | 'view' | 'edit' | 'owner', rows: Record<string, unknown>[] = []) => ({ my_level: level, data: rows as { id: string }[] });

beforeEach(forgetAccess);

describe('what is known of someone’s access', () => {
  it('is the table’s for every row that does not say otherwise', () => {
    learnPage('tasks', page('view', [{ id: 'milk' }, { id: 'shop', my_level: 'edit' }]), true);
    expect([accessOfTable('tasks'), accessOfNode('tasks', 'milk'), accessOfNode('tasks', 'shop')]).toEqual(['view', 'view', 'edit']);
    learnPage('tasks', page('view', [{ id: 'shop' }]), true);
    expect(accessOfNode('tasks', 'shop')).toBe('view');
  });

  it('a node has it in every table that shows it', () => {
    learnPage('tasks', page('view', [{ id: 'shop', my_level: 'edit' }]), true);
    learnPage('plan', page('view'), true);
    expect(accessOfNode('plan', 'shop')).toBe('edit');
  });

  it('is not told of a row that was not read, where it may have more than the table', () => {
    learnPage('tasks', page('view', [{ id: 'milk' }]), true);
    expect([toldAccessOfNode('tasks', 'milk'), toldAccessOfNode('tasks', 'other')]).toEqual(['view', undefined]);
    learnPage('board', page('edit', [{ id: 'theirs' }, { id: 'mine', my_level: 'owner' }]), true);
    expect(['theirs', 'mine', 'other'].map((id) => toldAccessOfNode('board', id))).toEqual(['edit', 'owner', undefined]);
    learnPage('plan', page('edit'), true);
    expect(toldAccessOfNode('plan', 'other')).toBe('edit');
    learnTables([{ id: 'plan', my_level: 'edit' }], true);
    expect([toldAccessOfNode('tables', 'plan'), toldAccessOfNode('tables', 'other')]).toEqual(['edit', undefined]);
  });

  it('a copy kept on the device tells only what the server has not told', () => {
    learnTables([{ id: 'tasks', my_level: 'edit' }], true);
    learnTables([{ id: 'tasks', my_level: 'view' }, { id: 'plan', my_level: 'view' }], false);
    expect([accessOfTable('tasks'), accessOfTable('plan')]).toEqual(['edit', 'view']);
  });

  it('how far they may share a table is kept with its level', () => {
    learnTables([{ id: 'tasks', my_level: 'edit', my_share_up_to: 'comment' }], true);
    learnPage('plan', { my_level: 'edit', my_share_up_to: 'view', data: [] }, true);
    learnPage('tables', { my_level: 'view', data: [{ id: 'diary', my_level: 'owner', my_share_up_to: 'edit' }] }, true);
    expect([shareUpToOfTable('tasks'), shareUpToOfTable('plan'), shareUpToOfTable('diary'), shareUpToOfTable('other')])
      .toEqual(['comment', 'view', 'edit', undefined]);
    learnTables([{ id: 'tasks', my_level: 'edit', my_share_up_to: 'none' }], false);
    expect(shareUpToOfTable('tasks')).toBe('comment');
    forgetAccess();
    expect(shareUpToOfTable('tasks')).toBeUndefined();
  });

  it('the columns page of a table goes by the table', () => {
    learnTables([{ id: 'tasks', my_level: 'view' }], true);
    expect(accessOfTable('__columns__:tasks')).toBe('view');
  });

  it('what someone just made they may change at once', () => {
    learnPage('board', page('view', [{ id: 'theirs' }, { id: 'shared', my_level: 'edit' }]), true);
    learnMade('board', 'mine', true);
    learnMade('board', 'made_signed_out', false);
    expect([accessOfNode('board', 'mine'), accessOfNode('board', 'made_signed_out'), accessOfNode('board', 'theirs')]).toEqual(['owner', 'edit', 'view']);
  });

  it('what is made under a node is open like that node, also in another table', () => {
    learnPage('board', page('view', [{ id: 'shared', my_level: 'edit' }]), true);
    learnPage('board_item', page('view'), true);
    learnMade('board_item', 'circle', true, { parentId: 'shared', parentTableId: 'board' });
    expect(accessOfNode('board_item', 'circle')).toBe('edit');
  });
});

describe('what a table offers', () => {
  it('everything while nothing is known', () => {
    const access = tableAccess('tasks');
    expect(access.may('owner', ['milk']) && access.mayAdd([null]) && access.mayAdd(['milk'])).toBe(true);
  });

  it('everything where the server does not tell levels (it leaves them empty), and the queue refuses nothing', () => {
    const untold = { my_level: '', my_share_up_to: '', data: [{ id: 'milk' }] } as unknown as Parameters<typeof learnPage>[1];
    for (const fresh of [false, true]) learnPage('tasks', untold, fresh);
    const access = tableAccess('tasks');
    expect([access.whyNot('edit'), access.whyNot('edit', ['milk']), access.mayAdd([null])]).toEqual([null, null, true]);
    expect([accessOfTable('tasks'), shareUpToOfTable('tasks'), toldAccessOfNode('tasks', 'milk')]).toEqual([undefined, undefined, undefined]);
  });

  it('to a viewer adding only under the nodes they may edit', () => {
    learnPage('tasks', page('view', [{ id: 'milk' }, { id: 'shop', my_level: 'edit' }]), true);
    const access = tableAccess('tasks');
    expect([access.mayAdd([]), access.mayAdd([null]), access.mayAdd(['milk']), access.mayAdd(['shop']), access.mayAdd(['shop', 'milk'])]).toEqual([false, false, false, true, false]);
    expect([access.may('edit', ['shop']), access.may('edit', ['shop', 'milk'])]).toEqual([true, false]);
    expect(access.whyNot('edit', ['milk'])).toBe('You can only read here, not change anything.');
  });

  it('to everyone a table, class or board of their own', () => {
    for (const list of ['tables', 'classes', 'board']) {
      learnPage(list, page('view'), true);
      expect(tableAccess(list).mayAdd([null])).toBe(true);
    }
  });

  it('deleting a table or a class only to who manages it', () => {
    learnPage('tables', page('view', [{ id: 'tasks', my_level: 'edit' }, { id: 'plan', my_level: 'admin' }]), true);
    const access = tableAccess('tables');
    expect([access.may(access.toDelete, ['tasks']), access.may(access.toDelete, ['plan'])]).toEqual([false, true]);
    expect([access.may(access.toPlace, ['tasks']), tableAccess('tasks').toDelete]).toEqual([false, 'edit']);
  });
});
