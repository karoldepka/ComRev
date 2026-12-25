import { describe, expect, it } from 'vitest';
import { mergedUses, namesOf, type UsedNode } from './recentlyUsed';

const used = (id: string, minute: number, more: Partial<UsedNode> = {}): UsedNode => ({
  row_id: id, table_id: 'goals', when: `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000000Z`, ...more,
});
const idsOf = (uses: UsedNode[]) => uses.map(({ row_id }) => row_id);

describe('mergedUses', () => {
  it('gives what this device has while the server has not answered', () => {
    expect(idsOf(mergedUses([used('b', 2), used('a', 1)], null))).toEqual(['b', 'a']);
  });

  it('puts what was used here since before the server’s list', () => {
    const merged = mergedUses([used('new', 9), used('a', 8)], [used('b', 5, { full_name: 'B', classes: [] }), used('a', 1, { full_name: 'A', classes: ['goal'] })]);
    expect(idsOf(merged)).toEqual(['new', 'a', 'b']);
    expect(merged[1]).toMatchObject({ full_name: 'A', classes: ['goal'], when: used('a', 8).when });
  });

  it('leaves out older uses the server does not list (deleted, or not shared any more)', () => {
    expect(idsOf(mergedUses([used('gone', 3)], [used('b', 5), used('a', 1)]))).toEqual(['b', 'a']);
  });

  it('keeps a name known here over the server’s', () => {
    const [merged] = mergedUses([used('a', 9, { full_name: 'Renamed' })], [used('a', 1, { full_name: 'Before', classes: ['goal'] })]);
    expect(merged).toMatchObject({ full_name: 'Renamed', classes: ['goal'] });
  });
});

describe('namesOf', () => {
  it('gives the nodes by id, as a history page has them', () => {
    expect(namesOf([used('a', 1, { full_name: 'A', classes: ['goal'] })])).toEqual({ a: { full_name: 'A', classes: ['goal'] } });
  });
});
