import { describe, expect, it } from 'vitest';
import type { DataRow, PagedResponse } from '../types/table';
import { askRows, findLeftOutRows } from './leftOutRows';

const muse = { id: 'muse', full_name: 'Meta Muse', done: false };
const claw = { id: 'claw', full_name: 'OpenClaw', done: true };
const table: DataRow[] = [muse, claw, { id: 'agent', full_name: 'Hermes Agent' }];
const columns = [{ id: 'done', types: ['boolean'] }];
const noServer = () => Promise.reject(new Error('the server was asked'));

describe('what the filters of a view leave out', () => {
  const here = askRows(() => table, columns, noServer);

  it('is told from the rows on this device when it has them all', async () => {
    expect(await findLeftOutRows(here, { done: 'true' }, null)).toEqual({ rowCount: 3 });
  });

  it('names the row the address points to only when the filters leave that one out', async () => {
    const linked = async (id: string) => (await findLeftOutRows(here, { done: 'true' }, id)).linkedRow;
    expect(await linked('muse')).toBe(muse);
    expect(await linked('claw'), 'it matches: only on another page').toBeUndefined();
    expect(await linked('deleted')).toBeUndefined();
  });

  it('is asked of the server when the device lacks rows, or can not check a filter', async () => {
    const asked: string[] = [];
    const server = async (params: URLSearchParams): Promise<PagedResponse> => {
      asked.push(params.toString());
      return { data: [muse], total: 450, page: 1, per_page: 1 };
    };
    expect(await findLeftOutRows(askRows(() => undefined, columns, server), { done: 'true' }, null)).toEqual({ rowCount: 450 });
    expect(asked).toEqual(['page=1&per_page=1&select=full_name']);
    const since = { when_created_after: '2026-01-01' };
    expect((await askRows(() => table, columns, server)(since)).total).toBe(450);
    expect(asked[1]).toContain('when_created_after=2026-01-01');
  });
});
