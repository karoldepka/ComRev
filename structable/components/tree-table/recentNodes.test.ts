import { describe, expect, it } from 'vitest';
import { WHEN_LAST_TOUCHED } from '../../services/lastTouched';
import type { DataRow } from '../../types/table';
import { recentNodes, recentResults, type RecentSource } from './recentNodes';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const touched = (id: string, minutesAgo: number, more: DataRow = {}): DataRow => ({
  id, full_name: `Node ${id}`, [WHEN_LAST_TOUCHED]: new Date(NOW - minutesAgo * 60_000).toISOString(), ...more,
});
const goals = (...rows: DataRow[]): RecentSource => ({ tableId: 'goals', tableTitle: 'Goals', rows });
const mantras = (...rows: DataRow[]): RecentSource => ({ tableId: 'mantras', tableTitle: 'Mantras', rows });
const idsOf = (nodes: { rowId: string }[]) => nodes.map(({ rowId }) => rowId);

describe('recentNodes', () => {
  it('gives the nodes touched last first, of every source', () => {
    expect(idsOf(recentNodes([goals(touched('a', 30), touched('b', 5)), mantras(touched('c', 10))], null))).toEqual(['b', 'c', 'a']);
  });

  it('gives a node of several sources once: its latest copy, in the first table that has it', () => {
    const [node, ...others] = recentNodes([goals(touched('a', 30, { full_name: 'Old name' })), mantras(touched('a', 1, { full_name: 'New name' }))], null);
    expect(others).toEqual([]);
    expect(node).toMatchObject({ tableId: 'goals', row: { full_name: 'New name' }, touchedAt: NOW - 60_000 });
  });

  it('keeps the latest copy when an older one comes after it', () => {
    const [node] = recentNodes([goals(touched('a', 1, { full_name: 'New name' })), goals(touched('a', 30, { full_name: 'Old name' }))], null);
    expect(node.row.full_name).toBe('New name');
  });

  it('leaves out the open node, nodes with no time and nodes past the limit', () => {
    const rows = [touched('open', 0), { id: 'never', full_name: 'Never' }, touched('a', 1), touched('b', 2), touched('c', 3)];
    expect(idsOf(recentNodes([goals(...rows)], 'open', 2))).toEqual(['a', 'b']);
  });

  it('compares times, not how they are written', () => {
    const utc = touched('utc', 0, { [WHEN_LAST_TOUCHED]: '2026-12-22T10:00:00Z' });
    const offset = touched('offset', 0, { [WHEN_LAST_TOUCHED]: '2026-12-22T10:30:00+01:00' });
    expect(idsOf(recentNodes([goals(offset, utc)], null))).toEqual(['utc', 'offset']);
  });
});

describe('recentResults', () => {
  const nodes = recentNodes([goals(touched('a', 5, { classes: ['goal'] }), touched('b', 90, { full_name: '' }))], null);

  it('says when each was touched', () => {
    expect(recentResults(nodes, false, NOW).map(({ title, detail }) => [title, detail])).toEqual([['Node a', '5 min ago'], ['Untitled', '1 h ago']]);
  });

  it('names the table when the search is in all tables', () => {
    expect(recentResults(nodes, true, NOW)[0]).toMatchObject({ kind: 'recent-row', rowId: 'a', tableId: 'goals', detail: 'Goals · 5 min ago' });
  });
});
