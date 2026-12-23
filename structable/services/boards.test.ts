import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { BOARD_CLASS_ID, recoverMissingBoards } from './boards';
import type { RejectedChange, ServerEvent, SyncClient } from './syncClient';

/** A client whose server refuses every placement on a board it does not have. */
function clientWithoutBoard() {
  const placement = (attempt: number): RejectedChange => ({
    id: `attempt${attempt}`, target: 'place_relation_item:board:b1:item', description: '', enqueued_at: 0, kind: 'place_relation_item',
    data: { table_id: BOARD_CLASS_ID, row_id: 'b1', field_id: 'parent_child', item_id: 'item' }, reason: 'node b1 does not exist', rejected_at: 0,
  });
  const made: string[] = [];
  let attempts = 0;
  const rejected$ = new BehaviorSubject<RejectedChange[]>([]);
  const events$ = new Subject<ServerEvent>();
  const api = {
    rejected$, events$,
    getQueueSummary: () => [],
    createRow: async (_table: string, id: string) => { made.push(id); },
    retryRejected: async () => { attempts += 1; rejected$.next([placement(attempts)]); },
  };
  return { api: api as unknown as SyncClient, rejected$, events$, refuse: () => rejected$.next([placement(0)]), made, attempts: () => attempts };
}

const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('recoverMissingBoards', () => {
  it('makes a missing board again, and sends what was refused for it again, but not round and round', async () => {
    const client = clientWithoutBoard();
    const stop = recoverMissingBoards(client.api);
    client.refuse();
    await settled();
    expect(client.made).toEqual(['b1']);
    // The server keeps refusing: whatever else it answers, the placement is not sent again each time.
    for (let answer = 0; answer < 5; answer += 1) {
      client.events$.next({ ack: { op_id: `other${answer}`, response: new Uint8Array() } });
      await settled();
    }
    expect(client.attempts()).toBe(2); // with the board made again, and once more when an answer came
    stop();
  });
});
