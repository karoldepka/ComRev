import { describe, expect, it } from 'vitest';
import { pageRowsLocally, sortLevelsOf } from './localRowQuery';

const rows = [
  { id: 'a', team: 'red', points: 3, name: 'Ann' },
  { id: 'b', team: 'blue', points: 5, name: 'Bob' },
  { id: 'c', team: 'red', points: 5, name: 'Cid' },
  { id: 'd', team: null, points: 1, name: 'Dee' },
  { id: 'e', team: 'blue', points: null, name: 'Eve' },
];
const idsSortedBy = (sort: string) => pageRowsLocally(rows, new URLSearchParams({ sort })).data.map((row) => row['id']);

describe('sort levels', () => {
  it('are read from the sort param, first first', () => {
    expect(sortLevelsOf('team:asc,points:desc:numeric')).toEqual([{ col: 'team', dir: 1 }, { col: 'points', dir: -1 }]);
    expect(sortLevelsOf(null)).toEqual([{ col: 'position', dir: 1 }]);
    expect(sortLevelsOf(' , ')).toEqual([{ col: 'position', dir: 1 }]);
  });
});

describe('rows sorted on this device as the server sorts them', () => {
  it('sort by one column, empty values last both ways', () => {
    expect(idsSortedBy('points:asc')).toEqual(['d', 'a', 'b', 'c', 'e']);
    expect(idsSortedBy('points:desc')).toEqual(['b', 'c', 'a', 'd', 'e']);
  });

  it('break ties by the next level', () => {
    expect(idsSortedBy('team:asc,points:desc')).toEqual(['b', 'e', 'c', 'a', 'd']);
    expect(idsSortedBy('team:desc,name:desc')).toEqual(['c', 'a', 'e', 'b', 'd']);
  });

  it('keep the loaded order of rows equal on every level', () => {
    expect(idsSortedBy('team:asc')).toEqual(['b', 'e', 'a', 'c', 'd']);
  });

  it('give the page asked for', () => {
    const page = pageRowsLocally(rows, new URLSearchParams({ sort: 'name:asc', page: '2', per_page: '2' }));
    expect(page.data.map((row) => row['id'])).toEqual(['c', 'd']);
    expect(page.total).toBe(5);
  });
});
