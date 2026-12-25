import { describe, expect, it } from 'vitest';
import { planGroupIndent, planGroupOutdent, selectedSiblingGroup } from './outliner';
import type { TreeRow } from './columns';
import type { DataRow } from '../../types/table';

// p
//   a
//   b
//     b1
//   c
// q
const lists: Record<string, string[]> = { p: ['a', 'b', 'c'], b: ['b1'] };
const rows: DataRow[] = ['p', 'a', 'b', 'b1', 'c', 'q'].map((id) => ({ id, full_name: id, parent_child: lists[id] ?? [] }));
const shown = (id: string, pathKey: string): TreeRow => ({
  row: rows.find((row) => row.id === id) ?? {}, rowId: id, pathKey, depth: pathKey.split('/').length - 1,
  parentId: pathKey.includes('/') ? pathKey.split('/').slice(-2)[0] : null, childIds: lists[id] ?? [], hasChildren: Boolean(lists[id]), isExpanded: true,
});
const treeRows = [shown('p', 'p'), shown('a', 'p/a'), shown('b', 'p/b'), shown('b1', 'p/b/b1'), shown('c', 'p/c'), shown('q', 'q')];
const childIdsOf = (id: string) => lists[id] ?? [];
const finalLists = (steps: { childLists: Map<string, string[]> }[]) => {
  const result = new Map<string, string[]>();
  steps.forEach((step) => step.childLists.forEach((ids, id) => result.set(id, ids)));
  return Object.fromEntries(result);
};

describe('the selected nodes moved together', () => {
  it('are the selected siblings of the cursor’s node, without those inside a selected one', () => {
    expect(selectedSiblingGroup(treeRows, [2, 3, 4], 4)).toEqual([2, 4]);
    expect(selectedSiblingGroup(treeRows, [1, 5], 5)).toEqual([5]);
    expect(selectedSiblingGroup(treeRows, [1, 5], 9)).toEqual([1]);
    expect(selectedSiblingGroup(treeRows, [], 1)).toEqual([]);
  });

  it('indent: the last children of the first one’s previous sibling, in order, one step each', () => {
    const steps = planGroupIndent(treeRows, [2, 4], rows, childIdsOf);
    expect(steps?.map((step) => step.rowId)).toEqual(['b', 'c']);
    expect(finalLists(steps ?? [])).toEqual({ a: ['b', 'c'], p: ['a'] });
    // The second step starts from the lists the first left: c goes after b, already under a.
    expect(Object.fromEntries(steps?.[1].childLists ?? [])).toEqual({ a: ['b', 'c'], p: ['a'] });
  });

  it('indent: nothing above the first, nothing moves', () => {
    expect(planGroupIndent(treeRows, [1, 2], rows, childIdsOf)).toBeNull();
  });

  it('outdent: right after their parent, in order', () => {
    const steps = planGroupOutdent(treeRows, [2, 4], childIdsOf);
    expect(steps?.map((step) => step.rowId)).toEqual(['b', 'c']);
    expect(steps?.map((step) => step.topLevelPlacement)).toEqual([{ afterId: 'p', beforeId: 'q' }, { afterId: 'b', beforeId: 'q' }]);
    expect(finalLists(steps ?? [])).toEqual({ p: ['a'] });
  });
});
