import { describe, expect, it } from 'vitest';
import type { ApiCustomColumn } from '../types/table';
import { deletionSteps, placedColumn, placeOfColumn, withColumnAt, withoutColumns, withPlacedColumn } from './columnPlaces';

const column = (id: string, groupId?: string): ApiCustomColumn => ({
  id, title: id, description: null, expression: null, position_before: null, position_after: null,
  parent_ids: groupId ? [groupId] : [], tree_parent_id: groupId ?? 'task', owner_ids: ['task'], types: ['text'], data_types: ['text'],
});
const columns = [column('a'), column('b'), { ...column('group'), is_group: true }, column('inside1', 'group'), column('inside2', 'group'), column('c')];
/** "b, group(inside1 inside2)": the tree in words. */
const inWords = (list: readonly ApiCustomColumn[], groupId: string | null = null): string => list
  .filter((each) => (each.parent_ids?.at(-1) ?? null) === groupId)
  .map((each) => (each.is_group ? `${each.id}(${inWords(list, each.id)})` : each.id)).join(' ');

describe('the place of a column', () => {
  it('is what it is under, and its neighbours there', () => {
    expect(placeOfColumn(columns, 'b')).toEqual({ treeParentId: 'task', groupId: null, afterId: 'a', beforeId: 'group' });
    expect(placeOfColumn(columns, 'inside1')).toEqual({ treeParentId: 'group', groupId: 'group', afterId: '', beforeId: 'inside2' });
    expect(placeOfColumn(columns, 'gone')).toBeNull();
  });

  it('is where it goes back to after a move', () => {
    const before = placeOfColumn(columns, 'b')!;
    const moved = withColumnAt(columns, 'b', { treeParentId: 'group', groupId: 'group', afterId: 'inside1', beforeId: '' });
    expect(inWords(moved)).toBe('a group(inside1 b inside2) c');
    expect(inWords(withColumnAt(moved, 'b', before))).toBe('a b group(inside1 inside2) c');
  });

  it('is found by the other neighbour when one is gone, and is the last without either', () => {
    const place = placeOfColumn(columns, 'b')!;
    expect(inWords(withColumnAt([column('group'), column('b')], 'b', place))).toBe('b group');
    expect(inWords(withColumnAt([column('b'), column('c')], 'b', place))).toBe('c b');
    expect(inWords(withColumnAt(columns, 'c', { ...place, afterId: '', beforeId: '' }))).toBe('c a b group(inside1 inside2)');
  });
});

describe('a deleted column', () => {
  it('leaves the columns of a group where the group was', () => {
    expect(inWords(withoutColumns(columns, ['group', 'a']))).toBe('b inside1 inside2 c');
  });

  it('has the columns of a group put after it before it goes, one after another', () => {
    const steps = (ids: string[]) => deletionSteps(columns, ids).map(({ group, movesOut }) => [group.id, ...movesOut.map(({ id, afterId }) => `${id} after ${afterId}`)]);
    expect(steps(['group'])).toEqual([['group', 'inside1 after group', 'inside2 after inside1']]);
    expect(steps(['a', 'gone'])).toEqual([['a']]);
    expect(steps(['group', 'inside1'])).toEqual([['group', 'inside2 after group'], ['inside1']]);
  });

  it('leaves what is in a group inside a group in the outer one, or where that was when both go', () => {
    const nested = [{ ...column('outer'), is_group: true }, { ...column('inner', 'outer'), is_group: true }, column('deep', 'inner')];
    const steps = (ids: string[]) => deletionSteps(nested, ids).map(({ group, movesOut }) => `${group.id} in ${group.tree_parent_id}: ${movesOut.map(({ id }) => id).join()}`);
    expect(steps(['inner'])).toEqual(['inner in outer: deep']);
    expect(steps(['inner', 'outer'])).toEqual(['inner in outer: deep', 'outer in task: deep']);
  });

  it('comes back at its place, a group with its columns', () => {
    for (const id of ['a', 'inside2', 'group']) {
      expect(inWords(withPlacedColumn(withoutColumns(columns, [id]), placedColumn(columns, id)!))).toBe(inWords(columns));
    }
  });

  it('does not take back a column that was moved elsewhere meanwhile', () => {
    const others = [...columns, { ...column('other'), is_group: true }];
    const without = withColumnAt(withoutColumns(others, ['group']), 'inside1', { treeParentId: 'other', groupId: 'other', afterId: '', beforeId: '' });
    expect(inWords(withPlacedColumn(without, placedColumn(others, 'group')!))).toBe('a b group(inside2) c other(inside1)');
  });
});
