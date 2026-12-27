import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tableAccess } from '../components/tree-table/useTableAccess';
import { accessOfNode, accessOfTable, forgetAccess, learnMade, learnPage, learnTables, shareUpToOfTable, toldAccessOfNode, toldAccessToManage } from './knownAccess';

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

  it('while nobody owns a table or class, its editors manage it, as the server says', () => {
    learnTables([{ id: 'plan', my_level: 'edit', may_manage: true }, { id: 'shared', my_level: 'edit', may_manage: false }], true);
    learnPage('tables', page('view', [{ id: 'tasks', my_level: 'edit', may_manage: true }]), true);
    learnPage('classes', page('view', [{ id: 'bug', my_level: 'edit', may_manage: true }, { id: 'theirs', my_level: 'edit' }]), true);
    const [tables, classes] = [tableAccess('tables'), tableAccess('classes')];
    expect(['plan', 'tasks', 'shared'].map((id) => tables.may(tables.toDelete, [id]))).toEqual([true, true, false]);
    expect(['bug', 'theirs'].map((id) => classes.may(classes.toDelete, [id]))).toEqual([true, false]);
    expect(tables.may(tables.toDelete, ['tasks', 'shared'])).toBe(false);
    expect([tables.may(tables.toPlace, ['tasks']), toldAccessToManage('tables', 'tasks')]).toEqual([true, 'admin']);
    // What it shows is changed on the table itself; everything else stays as its level says.
    expect(['plan', 'shared'].map((id) => tableAccess(id).may('admin'))).toEqual([true, false]);
    expect([accessOfTable('plan'), tables.of('tasks')]).toEqual(['edit', 'edit']);
  });

  it('…until someone owns it, or somebody else is signed in', () => {
    learnTables([{ id: 'plan', my_level: 'edit', may_manage: true }], true);
    learnTables([{ id: 'plan', my_level: 'edit', may_manage: false }], false);
    expect(tableAccess('plan').may('admin')).toBe(true);
    learnTables([{ id: 'plan', my_level: 'edit', may_manage: false }], true);
    expect(tableAccess('plan').may('admin')).toBe(false);
    learnTables([{ id: 'plan', my_level: 'edit', may_manage: true }], true);
    forgetAccess();
    learnTables([{ id: 'plan', my_level: 'edit' }], true);
    expect(tableAccess('plan').may('admin')).toBe(false);
  });

  it('an older copy does not say that something is closed: it may have been made or shared since', () => {
    learnTables([{ id: 'plan', my_level: 'none' }], false);
    learnPage('plan', page('none'), false);
    expect([accessOfTable('plan'), tableAccess('plan').may('edit')]).toEqual([undefined, true]);
    learnTables([{ id: 'plan', my_level: 'none' }], true);
    expect(tableAccess('plan').may('edit')).toBe(false);
  });

  it('a table made where none was, signed out, can be edited at once', () => {
    learnPage('tables', page('edit'), true);
    learnTables([{ id: 'plan', my_level: 'none' }], true);
    learnMade('tables', 'plan', false);
    expect(accessOfTable('plan')).toBe('edit');
  });

  it('who makes a table or class manages it, signed in or not', () => {
    learnPage('tables', page('view'), true);
    learnPage('classes', page('view'), true);
    learnMade('tables', 'mine', true);
    learnMade('tables', 'everyones', false);
    learnMade('classes', 'kind', false);
    const manages = (list: string, id: string) => tableAccess(list).may('admin', [id]);
    expect([manages('tables', 'mine'), manages('tables', 'everyones'), manages('classes', 'kind')]).toEqual([true, true, true]);
  });
});
