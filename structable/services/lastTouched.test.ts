import { describe, expect, it } from 'vitest';
import { laterTime, madeAt, TOUCH_INTERVAL_MS, touchable, touchDue, WHEN_LAST_TOUCHED } from './lastTouched';
import { overlayRows } from './queuedOverlay';
import { queuedChangeText, type ChangeNames } from './pendingChanges';
import type { QueuedChange } from './syncClient';
import type { PagedResponse } from '../types/table';

const EARLIER = '2026-12-20T10:00:00.000Z';
const LATER = '2026-12-21T09:30:00.000Z';

describe('when a node was last touched', () => {
  it('sends one touch of a node a minute from a tab', () => {
    const sent = new Map([['a', 1_000]]);
    expect(touchDue(sent, 'b', 1_500)).toBe(true);
    expect(touchDue(sent, 'a', 1_000 + TOUCH_INTERVAL_MS - 1)).toBe(false);
    expect(touchDue(sent, 'a', 1_000 + TOUCH_INTERVAL_MS)).toBe(true);
    expect(touchDue(sent, 'a', 500)).toBe(true); // the clock went back: not stuck for a minute
  });

  it('touches nodes only: not the list of tables, nor rows made on the device', () => {
    expect(touchable('tbl', 'row')).toBe(true);
    expect(touchable('tables', 'tbl')).toBe(false);
    expect(touchable('__columns__:tbl', 'col')).toBe(false);
    expect(touchable('tbl', '')).toBe(false);
  });

  it('keeps the later time', () => {
    expect(laterTime(EARLIER, LATER)).toBe(LATER);
    expect(laterTime(LATER, EARLIER)).toBe(LATER);
    expect(laterTime(undefined, LATER)).toBe(LATER);
    expect(laterTime(LATER, 'not a time')).toBe(LATER);
  });

  const touch = (rowId: string, when: string): QueuedChange => ({
    id: `op/touch_row:${rowId}`, target: `touch_row:${rowId}`, description: 'Opened row', enqueued_at: 0, kind: 'touch_row',
    data: { table_id: 'tbl', row_id: rowId, when },
  });

  it('shows a waiting touch at once in the node’s When Last Touched', () => {
    const page: PagedResponse = {
      data: [{ id: 'a', full_name: 'Alpha', [WHEN_LAST_TOUCHED]: EARLIER }, { id: 'b', full_name: 'Beta', [WHEN_LAST_TOUCHED]: LATER }],
      total: 2, page: 1, per_page: 50,
    };
    const shown = overlayRows(page, 'tbl', new URLSearchParams(), [touch('a', LATER), touch('b', EARLIER)]).data;
    expect(shown.map((row) => row[WHEN_LAST_TOUCHED])).toEqual([LATER, LATER]);
  });

  it('starts a node made here, not sent yet, changed and touched when it was made', () => {
    const made: QueuedChange = {
      id: 'op/create_row:n', target: 'create_row:n', description: 'Create row', enqueued_at: Date.parse(LATER), kind: 'create_row',
      data: { table_id: 'tbl', id: 'n', values: { full_name: 'New', when_created: EARLIER } },
    };
    const page: PagedResponse = { data: [], total: 0, page: 1, per_page: 50 };
    const [shown] = overlayRows(page, 'tbl', new URLSearchParams(), [made]).data;
    expect(shown).toMatchObject(madeAt(EARLIER));
    expect(madeAt(EARLIER)).toEqual({ when_created: EARLIER, when_last_modified: EARLIER, [WHEN_LAST_TOUCHED]: EARLIER });
  });

  it('says in the sync panel which node was opened, by name', () => {
    const names: ChangeNames = {
      node: (id) => (id === 'a' ? { full_name: 'Alpha', classes: [] } : undefined),
      columnLabel: () => undefined,
      tableTitle: () => undefined,
    };
    const said = queuedChangeText(touch('a', LATER), names);
    expect(said).toContain('Opened');
    expect(said).toContain('Alpha');
  });
});
