import { describe, expect, it } from 'vitest';
import type { DataRow } from '../types/table';
import {
  ancestorIds, ancestorPaths, childEditsForItem, childEditsForList, copySubtrees, creationsOf, descendantIds, matchesInTree, placeAmong, planMove, subtreeRows, subtreeView,
  type ChildEdit,
} from './rowTree';

const node = (id: string, children: string[] = [], fields: DataRow = {}): DataRow => ({ id, ...fields, parent_child: children });
const ids = (rows: DataRow[]) => rows.map((row) => row.id);

/**
 * root
 * ├── a
 * │   └── a1
 * └── b
 *     ├── b1
 *     └── b2
 */
const tree = (): DataRow[] => [node('root', ['a', 'b']), node('a', ['a1']), node('a1'), node('b', ['b1', 'b2']), node('b1'), node('b2')];

describe('the outline as rows', () => {
  it('finds everything under a node, and everything above it', () => {
    expect([...descendantIds(tree(), 'root')].sort()).toEqual(['a', 'a1', 'b', 'b1', 'b2']);
    expect([...descendantIds(tree(), 'b1')]).toEqual([]);
    expect([...ancestorIds(tree(), ['b2'])].sort()).toEqual(['b', 'root']);
  });

  it('survives nodes under each other in a circle', () => {
    const circle = [node('x', ['y']), node('y', ['x'])];
    expect([...descendantIds(circle, 'x')].sort()).toEqual(['x', 'y']);
    expect([...ancestorIds(circle, ['x'])].sort()).toEqual(['x', 'y']);
    expect(ids(subtreeRows(circle, ['x']).nodes)).toEqual(['x', 'y']);
  });

  it('takes subtrees in outline order, and says when a node under them is not loaded', () => {
    expect(subtreeRows(tree(), ['b', 'a'])).toEqual({ nodes: [tree()[3], tree()[4], tree()[5], tree()[1], tree()[2]], complete: true });
    const missing = subtreeRows(tree().filter((row) => row.id !== 'b2'), ['b']);
    expect(ids(missing.nodes)).toEqual(['b', 'b1']);
    expect(missing.complete).toBe(false);
  });

  it('zooms into a node: its path from the top, then everything under it', () => {
    const view = subtreeView(tree(), 'b')!;
    expect(ids(view.path)).toEqual(['root', 'b']);
    expect(ids(view.rows)).toEqual(['root', 'b', 'b1', 'b2']);
    expect(subtreeView(tree(), 'gone')).toBeNull();
    expect(ancestorPaths(tree(), ['b2', 'root']).get('b2')!.map((row) => row.id)).toEqual(['root', 'b']);
    expect(ancestorPaths(tree(), ['root']).has('root')).toBe(false);
  });
});

describe('matches in their places in the tree', () => {
  it('come with the nodes above them, and tell which are there for that only', () => {
    const rows = tree();
    const [, a, a1, b] = rows;
    const shown = matchesInTree(rows, [a1, b]);
    expect(ids(shown.rows)).toEqual(['root', 'a', 'a1', 'b']);
    expect([...shown.leading].sort()).toEqual(['a', 'root']);
    expect(matchesInTree(rows, [a, a1]).leading).toEqual(new Set(['root']));
    expect(matchesInTree(rows, [])).toEqual({ rows: [], leading: new Set() });
  });
});

describe('copying subtrees', () => {
  it('copies content with new ids and the same tree among the copies, without identity or history', () => {
    let next = 0;
    const rows = [
      node('b', ['b1', 'elsewhere'], { full_name: 'B', when_created: '2026-01-01', who_created: 'someone', position: 'a0' }),
      node('b1', [], { full_name: 'B1', hours: 3 }),
    ];
    const copy = copySubtrees(rows, ['b'], () => `new${++next}`, new Set(['hours']));
    expect(copy.rootIds).toEqual(['new1']);
    expect(copy.rows).toEqual([
      { full_name: 'B', id: 'new1', parent_child: ['new2'] },
      { full_name: 'B1', id: 'new2', parent_child: [] },
    ]);
    expect(copy.idOfCopy.get('b1')).toBe('new2');
  });
});

describe('making nodes', () => {
  const made = (rows: DataRow[], rootIds: string[], parentId: string | null, afterId = '') => {
    const { creations, places } = creationsOf(rows, rootIds, parentId, afterId);
    return { creations: creations.map(({ row, under }) => [row.id, under?.parentId ?? null, under?.afterId ?? '']), places };
  };

  it('makes each in the one it stands in, parents first', () => {
    expect(made(tree(), ['root'], 'home', 'before')).toEqual({
      creations: [['root', 'home', 'before'], ['a', 'root', ''], ['b', 'root', 'a'], ['a1', 'a', ''], ['b1', 'b', ''], ['b2', 'b', 'b1']],
      places: [],
    });
  });

  it('several side by side, at the top level without a parent', () => {
    expect(made(tree(), ['a', 'b1'], 'home').creations).toEqual([['a', 'home', ''], ['b1', 'home', 'a'], ['a1', 'a', '']]);
    expect(made(tree(), ['a', 'b1'], null).creations).toEqual([['a', null, ''], ['b1', null, ''], ['a1', 'a', '']]);
  });

  it('makes one that stands in several once, and places it in the others', () => {
    const shared = [node('x', ['both']), node('y', ['first', 'both']), node('both'), node('first')];
    expect(made(shared, ['x', 'y'], null)).toEqual({
      creations: [['x', null, ''], ['y', null, ''], ['both', 'x', ''], ['first', 'y', '']],
      places: [{ kind: 'place', parentId: 'y', itemId: 'both', afterId: 'first', beforeId: '' }],
    });
  });

  it('ends on nodes under each other in a circle', () => {
    expect(made([node('x', ['y']), node('y', ['x'])], ['x'], null).creations).toEqual([['x', null, ''], ['y', 'x', '']]);
  });

  it('says between which children a new one stands', () => {
    expect(placeAmong('p', ['a', 'new', 'b'], 'new')).toEqual({ parentId: 'p', afterId: 'a', beforeId: 'b' });
    expect(placeAmong('p', ['new'], 'new')).toEqual({ parentId: 'p', afterId: undefined, beforeId: undefined });
  });
});

describe('moving nodes', () => {
  it('changes only the lists that change: out of the old parent, at the end of the new one', () => {
    expect(planMove(tree(), 'a1', 'b')).toEqual(new Map([['a', []], ['b', ['b1', 'b2', 'a1']]]));
    expect(planMove(tree(), 'a', null)).toEqual(new Map([['root', ['b']]]));
    expect(planMove(tree(), 'b1', 'b')).toEqual(new Map());
  });

  it('refuses to move a node under itself or under a node below it', () => {
    expect(() => planMove(tree(), 'b', 'b')).toThrow(/under itself/);
    expect(() => planMove(tree(), 'root', 'b2')).toThrow(/under itself/);
  });

  it('sends a move between parents as ONE move (the later of two concurrent moves wins)', () => {
    const oldLists = new Map(tree().map((row) => [row.id as string, row.parent_child as string[]]));
    const edits = childEditsForItem('a1', planMove(tree(), 'a1', 'b'), (parentId) => oldLists.get(parentId) ?? []);
    expect(edits).toEqual([{ kind: 'move', fromParentId: 'a', parentId: 'b', itemId: 'a1', afterId: 'b2', beforeId: '' }]);
  });

  it('sends nothing for an item whose neighbours did not change', () => {
    const edits = childEditsForItem('b1', new Map([['b', ['b1', 'b2']]]), () => ['b1', 'b2']);
    expect(edits).toEqual([]);
  });
});

/** A parent's children after `edits`, as the server applies them (a place goes after its `afterId`; '' = first). */
function applyEdits(list: string[], edits: ChildEdit[]): string[] {
  let result = [...list];
  for (const edit of edits) {
    result = result.filter((id) => id !== edit.itemId);
    if (edit.kind === 'remove') continue;
    const at = edit.afterId === '' ? 0 : result.indexOf(edit.afterId) + 1;
    if (edit.afterId !== '' && at === 0) throw new Error(`placed after ${edit.afterId}, which is not there`);
    result.splice(at, 0, edit.itemId);
  }
  return result;
}

/** A pseudo-random generator with a seed: the same lists on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe('a whole new children list as per-child edits', () => {
  it('turns any list into any other (random reorders, removals and additions)', () => {
    const random = seeded(7);
    for (let round = 0; round < 500; round += 1) {
      const previous = Array.from({ length: Math.floor(random() * 8) }, (_, index) => `p${index}`);
      const kept = previous.filter(() => random() > 0.2);
      const added = Array.from({ length: Math.floor(random() * 3) }, (_, index) => `n${index}`);
      const next = [...kept, ...added].sort(() => random() - 0.5);
      expect(applyEdits(previous, childEditsForList('parent', previous, next)), `${previous} → ${next}`).toEqual(next);
    }
  });

  it('moves as few items as it can: one item moved is one edit', () => {
    expect(childEditsForList('parent', ['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'])).toEqual([]);
    expect(childEditsForList('parent', ['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'])).toEqual([
      { kind: 'place', parentId: 'parent', itemId: 'a', afterId: 'd', beforeId: '' },
    ]);
    expect(childEditsForList('parent', ['a', 'b', 'c'], ['a', 'c'])).toEqual([{ kind: 'remove', parentId: 'parent', itemId: 'b' }]);
  });
});
