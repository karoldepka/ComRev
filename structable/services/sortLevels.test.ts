import { describe, expect, it } from 'vitest';
import type { StoredSort } from './localStore';
import { sortLevelOf, thenByUnder, withoutSortColumn, withThenBy } from './sortLevels';

const team: StoredSort = { col: 'team', dir: 'asc' };
const points: StoredSort = { col: 'points', dir: 'desc' };
const name: StoredSort = { col: 'name', dir: 'asc' };

describe('then by', () => {
  it('adds a level last, or changes its direction in its place', () => {
    expect(withThenBy(team, [], points)).toEqual([points]);
    expect(withThenBy(team, [points], name)).toEqual([points, name]);
    expect(withThenBy(team, [points, name], { col: 'points', dir: 'asc' })).toEqual([{ col: 'points', dir: 'asc' }, name]);
  });

  it('is not added on the column sorted by first', () => {
    expect(withThenBy(team, [points], { col: 'team', dir: 'desc' })).toEqual([points]);
  });
});

describe('removing a column from the sort', () => {
  it('leaves the other levels', () => {
    expect(withoutSortColumn(team, [points, name], 'points')).toEqual({ primary: team, thenBy: [name] });
  });

  it('makes the next level the first when the first is removed', () => {
    expect(withoutSortColumn(team, [points, name], 'team')).toEqual({ primary: points, thenBy: [name] });
  });

  it('leaves no sort when the only level is removed', () => {
    expect(withoutSortColumn(team, [], 'team')).toBeNull();
  });
});

describe('levels that apply', () => {
  it('skip the first level\'s column and columns not in the table', () => {
    expect(thenByUnder(points, [points, name, team], (col) => col !== 'team')).toEqual([name]);
  });

  it('number the columns from the first level', () => {
    expect(sortLevelOf(team, [points, name], 'team')).toBe(1);
    expect(sortLevelOf(team, [points, name], 'name')).toBe(3);
    expect(sortLevelOf(team, [points, name], 'other')).toBe(0);
  });
});
