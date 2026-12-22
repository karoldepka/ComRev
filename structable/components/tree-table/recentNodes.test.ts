import { describe, expect, it } from 'vitest';
import { WHEN_LAST_TOUCHED } from '../../services/lastTouched';
import type { DataRow } from '../../types/table';
import type { UsedNode } from '../../services/recentlyUsed';
import { lastTouchedNodes, ownRecentNodes, recentResults, type RecentSource } from './recentNodes';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const touched = (id: string, minutesAgo: number, more: DataRow = {}): DataRow => ({
  id, full_name: `Node ${id}`, [WHEN_LAST_TOUCHED]: new Date(NOW - minutesAgo * 60_000).toISOString(), ...more,
});
const goals = (...rows: DataRow[]): RecentSource => ({ tableId: 'goals', tableTitle: 'Goals', rows });
const mantras = (...rows: DataRow[]): RecentSource => ({ tableId: 'mantras', tableTitle: 'Mantras', rows });
const idsOf = (nodes: { rowId: string }[]) => nodes.map(({ rowId }) => rowId);

describe('lastTouchedNodes', () => {
  it('gives the nodes touched last first, of every source', () => {
    expect(idsOf(lastTouchedNodes([goals(touched('a', 30), touched('b', 5)), mantras(touched('c', 10))], null))).toEqual(['b', 'c', 'a']);
  });

  it('gives a node of several sources once: its latest copy, in the first table that has it', () => {
    const [node, ...others] = lastTouchedNodes([goals(touched('a', 30, { full_name: 'Old name' })), mantras(touched('a', 1, { full_name: 'New name' }))], null);
    expect(others).toEqual([]);
    expect(node).toMatchObject({ tableId: 'goals', title: 'New name', usedAt: NOW - 60_000 });
  });

  it('keeps the latest copy when an older one comes after it', () => {
    const [node] = lastTouchedNodes([goals(touched('a', 1, { full_name: 'New name' })), goals(touched('a', 30, { full_name: 'Old name' }))], null);
    expect(node.title).toBe('New name');
  });

  it('leaves out the open node, nodes with no time and nodes past the limit', () => {
    const rows = [touched('open', 0), { id: 'never', full_name: 'Never' }, touched('a', 1), touched('b', 2), touched('c', 3)];
    expect(idsOf(lastTouchedNodes([goals(...rows)], 'open', 2))).toEqual(['a', 'b']);
  });

  it('compares times, not how they are written', () => {
    const utc = touched('utc', 0, { [WHEN_LAST_TOUCHED]: '2026-12-22T10:00:00Z' });
    const offset = touched('offset', 0, { [WHEN_LAST_TOUCHED]: '2026-12-22T10:30:00+01:00' });
    expect(idsOf(lastTouchedNodes([goals(offset, utc)], null))).toEqual(['utc', 'offset']);
  });
});

describe('ownRecentNodes', () => {
  const used = (id: string, more: Partial<UsedNode> = {}): UsedNode => ({ row_id: id, table_id: 'goals', when: '2026-12-22T11:55:00.000000Z', full_name: `Node ${id}`, classes: [], ...more });
  const shown = (uses: UsedNode[], openNodeId: string | null = null, limit = 10) => ownRecentNodes({
    uses,
    findNode: (id) => (id === 'loaded' ? { full_name: 'Its name now', classes: ['goal'] } : undefined),
    titleOfTable: () => 'Goals',
    openNodeId,
  }, limit);

  it('keeps their order, without the open node, up to the limit', () => {
    expect(idsOf(shown([used('a'), used('open'), used('b'), used('c')], 'open', 2))).toEqual(['a', 'b']);
  });

  it('names a node as it is loaded here, else as it was known', () => {
    expect(shown([used('loaded'), used('b')]).map(({ title, classIds }) => [title, classIds])).toEqual([['Its name now', ['goal']], ['Node b', []]]);
  });

  it('leaves out a node with no name known, but not one with an empty name', () => {
    expect(shown([used('a', { full_name: undefined }), used('b', { full_name: '' })]).map(({ title }) => title)).toEqual(['Untitled']);
  });

  it('leaves out columns and tables: they are no nodes to go to', () => {
    expect(shown([used('a', { table_id: 'columns' }), used('b', { table_id: 'tables' })])).toEqual([]);
  });
});

describe('recentResults', () => {
  const nodes = lastTouchedNodes([goals(touched('a', 5, { classes: ['goal'] }), touched('b', 90, { full_name: '' }))], null);

  it('says when each was touched', () => {
    expect(recentResults(nodes, false, NOW).map(({ title, detail }) => [title, detail])).toEqual([['Node a', '5 min ago'], ['Untitled', '1 h ago']]);
  });

  it('names the table when the search is in all tables', () => {
    expect(recentResults(nodes, true, NOW)[0]).toMatchObject({ kind: 'recent-row', rowId: 'a', tableId: 'goals', detail: 'Goals · 5 min ago' });
  });
});
