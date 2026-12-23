import { describe, expect, it } from 'vitest';
import type { PagedResponse } from '../types/table';
import { ALL_ROWS, cachedTablePage, fetchEveryRow, fetchTablePage, pageCount, peekTablePage } from './pagedRows';

const SORTED = new URLSearchParams({ sort: 'full_name:asc' });

/** A server with `total` rows (n1, n2, …), and which pages it was asked for. */
function server(total: number) {
  const asked: number[] = [];
  let atOnce = 0;
  const most = { atOnce: 0 };
  const rows = Array.from({ length: total }, (_, index) => ({ id: `n${index + 1}` }));
  const read = (params: URLSearchParams): PagedResponse => {
    const page = Number(params.get('page'));
    const perPage = Number(params.get('per_page'));
    return { data: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, per_page: perPage };
  };
  const fetchPage = async (params: URLSearchParams) => {
    asked.push(Number(params.get('page')));
    most.atOnce = Math.max(most.atOnce, ++atOnce);
    // Later pages answer first.
    await new Promise((resolve) => { setTimeout(resolve, 10 - Number(params.get('page'))); });
    atOnce -= 1;
    return read(params);
  };
  return { asked, most, rows, read, fetchPage };
}

const noCopies = () => undefined;
const ids = (page: PagedResponse | undefined) => page?.data.map((row) => row['id']);

describe('every row on one page', () => {
  it('reads the first page, then the others side by side, and keeps their order', async () => {
    const { fetchPage, asked, most, rows } = server(1_850);
    const page = await fetchTablePage(fetchPage, noCopies, SORTED, 1, ALL_ROWS);
    expect(ids(page)).toEqual(rows.map((row) => row.id));
    expect(page).toMatchObject({ total: 1_850, page: 1, per_page: 1_850 });
    expect(asked[0]).toBe(1);
    expect([...asked].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(most.atOnce).toBe(6);
  });

  it('asks once for a table that fits a backend page, and for an empty one', async () => {
    const small = server(200);
    expect((await fetchTablePage(small.fetchPage, noCopies, SORTED, 1, ALL_ROWS)).data).toHaveLength(200);
    expect(small.asked).toEqual([1]);
    const empty = server(0);
    expect((await fetchTablePage(empty.fetchPage, noCopies, SORTED, 1, ALL_ROWS)).data).toEqual([]);
    expect(empty.asked).toEqual([1]);
  });

  it('reads on when rows were added meanwhile', async () => {
    const { fetchPage, rows } = server(400);
    const added = async (params: URLSearchParams) => {
      const answer = await fetchPage(params);
      if (params.get('page') === '1') rows.push({ id: 'new' });
      return answer;
    };
    expect(await fetchEveryRow(added, SORTED)).toHaveLength(401);
  });

  it('misses no row when one deleted here is still on the server', async () => {
    const { read } = server(201);
    // As the queue is laid over each page: n5 is gone from its page and from the total.
    const withoutDeleted = (params: URLSearchParams): PagedResponse => {
      const page = read(params);
      return { ...page, data: page.data.filter((row) => row['id'] !== 'n5'), total: page.total - 1 };
    };
    expect(await fetchEveryRow(async (params) => withoutDeleted(params), SORTED)).toHaveLength(200);
    expect(ids(peekTablePage(withoutDeleted, SORTED, 1, ALL_ROWS))).toContain('n201');
  });

  it('comes from copies only when every page has one', async () => {
    const { read } = server(450);
    const withoutThird = (params: URLSearchParams) => (params.get('page') === '3' ? undefined : read(params));
    expect(peekTablePage(read, SORTED, 1, ALL_ROWS)?.data).toHaveLength(450);
    expect(peekTablePage(withoutThird, SORTED, 1, ALL_ROWS)).toBeUndefined();
    expect((await cachedTablePage(async (params) => read(params), SORTED, 1, ALL_ROWS))?.data).toHaveLength(450);
    expect(await cachedTablePage(async (params) => withoutThird(params), SORTED, 1, ALL_ROWS)).toBeUndefined();
  });

  it('stops at a failed page', async () => {
    const { read } = server(450);
    const failing = async (params: URLSearchParams) => {
      if (params.get('page') === '2') throw new Error('HTTP 503');
      return read(params);
    };
    await expect(fetchEveryRow(failing, SORTED)).rejects.toThrow('HTTP 503');
  });
});

describe('a page of so many rows', () => {
  it('is made up of whole backend pages', async () => {
    const { fetchPage, asked } = server(1_200);
    const page = await fetchTablePage(fetchPage, noCopies, SORTED, 2, 500);
    expect(ids(page)?.slice(0, 1)).toEqual(['n501']);
    expect(page.data).toHaveLength(500);
    expect(asked).toHaveLength(4); // of 125 rows: the largest size up to 200 that divides 500
  });

  it('counts: one page for every row, at least one', () => {
    expect(pageCount(1_001, 500)).toBe(3);
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(1_001, ALL_ROWS)).toBe(1);
  });
});
