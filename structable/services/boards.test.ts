import { describe, expect, it } from 'vitest';
import { addBoardItem, BOARD_CLASS_ID, BOARD_ITEM_CLASS_ID, cachedBoard, createBoard } from './boards';
import { overlayRows } from './queuedOverlay';
import type { ChildPlace, DataRow } from '../types/table';
import type { QueuedChange, SyncClient } from './syncClient';

/** A client that keeps what is made as waiting changes; `copies`: the tables this device has read. */
function clientWith(copies: Record<string, DataRow[]> = {}): SyncClient {
  const queue: QueuedChange[] = [];
  const rowsOf = (tableId: string, data: DataRow[]) =>
    overlayRows({ data, total: data.length, page: 1, per_page: 200 }, tableId, new URLSearchParams(), queue);
  const api = {
    createRow: async (tableId: string, id: string, values: DataRow, place?: ChildPlace) => {
      queue.push({
        id: `op_${id}`, target: `create_row:${id}`, description: '', enqueued_at: 0, kind: 'create_row',
        data: { table_id: tableId, id, values, parent_id: place?.parentId, after_id: place?.afterId },
      });
    },
    cachedDataRows: async (tableId: string) => (copies[tableId] ? rowsOf(tableId, copies[tableId]) : undefined),
    rowsMadeHere: (tableId: string) => rowsOf(tableId, []).data,
  };
  return api as unknown as SyncClient;
}

const note = { id: 'note', name: 'Hello', x: 1, y: 2, width: 3, height: 4, look: {}, nodeId: null, tableId: null };

describe('a board on this device', () => {
  it('is there as soon as it is made, with what is drawn on it, though no board was ever read here', async () => {
    const api = clientWith();
    const boardId = createBoard(api, 'Plan');
    await addBoardItem(api, boardId, note, '');
    const kept = await cachedBoard(api, boardId);
    expect(kept?.board).toMatchObject({ id: boardId, full_name: 'Plan', classes: [BOARD_CLASS_ID] });
    expect(kept?.items).toMatchObject([{ id: 'note', name: 'Hello', x: 1 }]);
  });

  it('is not known when it is neither read nor made here', async () => {
    expect(await cachedBoard(clientWith(), 'elsewhere')).toBeUndefined();
  });

  it('comes from the copies where there are some', async () => {
    const api = clientWith({
      [BOARD_CLASS_ID]: [{ id: 'b', full_name: 'Kept', classes: [BOARD_CLASS_ID], parent_child: ['i'] }],
      [BOARD_ITEM_CLASS_ID]: [{ id: 'i', full_name: 'Shape', classes: [BOARD_ITEM_CLASS_ID] }],
    });
    expect((await cachedBoard(api, 'b'))?.items.map(({ name }) => name)).toEqual(['Shape']);
  });
});
