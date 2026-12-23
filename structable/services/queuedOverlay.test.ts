import { describe, expect, it } from 'vitest';
import { supersededByOwnChanges } from './queuedOverlay';
import type { QueuedChange, SentChange, ServerEvent } from './syncClient';

const edit = (id: string, value: boolean, hlc: string): QueuedChange => ({
  id, target: 'patch_cell:t:r:done', description: 'edit', enqueued_at: 0, hlc, kind: 'patch_cell',
  data: { table_id: 't', row_id: 'r', col_id: 'done', value },
});
const echo = (value: boolean, hlc: string): ServerEvent =>
  ({ cell_value: { table_id: 't', row_id: 'r', col_id: 'done', value, hlc }, operation_id: `op-${hlc}` });

describe('own echoes of a cell', () => {
  const now = 10_000;
  // Quick toggles: yes (hlc 1), no (hlc 2), both answered already; the echo of "yes" arrives last.
  const sent: SentChange[] = [{ change: edit('a', true, '1'), sentAt: now - 400 }, { change: edit('b', false, '2'), sentAt: now - 200 }];

  it('drops the echo of an older toggle once a newer one was sent, not only while it is queued', () => {
    expect(supersededByOwnChanges(echo(true, '1'), sent, now - 3_000, [])).toBe(true);
  });

  it('shows the echo of the newest toggle, and any once the sent ones are older than the window', () => {
    expect(supersededByOwnChanges(echo(false, '2'), sent, now - 3_000, [])).toBe(false);
    expect(supersededByOwnChanges(echo(true, '1'), sent, now, [])).toBe(false);
  });

  it('still drops an echo older than a queued edit', () => {
    expect(supersededByOwnChanges(echo(true, '1'), [], now, [edit('b', false, '2')])).toBe(true);
  });
});
