import { describe, expect, it } from 'vitest';
import type { ApiRemark } from '../types/table';
import { extraChangedSince, flagsAfter, idsAfter, remarksAfter, remarksByCell } from './liveExtras';
import type { QueuedChange, RemarkData, ServerEvent } from './syncClient';

const at = (...cells: string[]) => cells.map((cell) => ({ row_id: cell.split(':')[0], column_id: cell.split(':')[1] }));
const told = (id: string, body: string, ...cells: string[]): RemarkData => (
  { id, body, kind: 'comment', is_private: false, user_ids_can_read: [], resolved_at: '', targets: at(...cells) });
const kept = (id: string, body: string, ...cells: string[]): ApiRemark => ({ ...told(id, body, ...cells), resolved_at: null });
const bodies = (byCell: Record<string, ApiRemark[]>) => Object.fromEntries(Object.entries(byCell).map(([cell, remarks]) => [cell, remarks.map((remark) => remark.body)]));

describe('remarks as others change them', () => {
  const byCell = remarksByCell([kept('a', 'first', 't1:due', 't2:due'), kept('b', 'second', 't1:due')]);

  it('come at every cell they name, and stay in their place when edited', () => {
    expect(bodies(remarksAfter(byCell, { kind: 0, data: told('c', 'third', 't1:due') }))).toEqual({ 't1:due': ['first', 'second', 'third'], 't2:due': ['first'] });
    expect(bodies(remarksAfter(byCell, { kind: 0, data: told('a', 'edited', 't1:due', 't2:due') }))).toEqual({ 't1:due': ['edited', 'second'], 't2:due': ['edited'] });
  });

  it('leave the cells they no longer name, and all of them when deleted', () => {
    expect(bodies(remarksAfter(byCell, { kind: 0, data: told('a', 'first', 't3:due') }))).toEqual({ 't1:due': ['second'], 't3:due': ['first'] });
    expect(bodies(remarksAfter(byCell, { kind: 1, data: told('a', '') }))).toEqual({ 't1:due': ['second'] });
  });

  it('say when nobody resolved them', () => {
    expect(remarksAfter({}, { kind: 0, data: told('a', 'open', 't1:due') })['t1:due'][0].resolved_at).toBeNull();
  });
});

it('flags and hidden things come and go', () => {
  expect(flagsAfter({ a: 'red' }, { kind: 0, data: { key: 'b', color: 'blue' } })).toEqual({ a: 'red', b: 'blue' });
  expect(flagsAfter({ a: 'red', b: 'blue' }, { kind: 1, data: { key: 'a', color: '' } })).toEqual({ b: 'blue' });
  expect(idsAfter(['a', 'b'], 0, 'a')).toEqual(['a', 'b']);
  expect(idsAfter(['a'], 0, 'b')).toEqual(['a', 'b']);
  expect(idsAfter(['a', 'b'], 1, 'a')).toEqual(['b']);
});

describe('our own changes coming back', () => {
  const flag = (operation: string, color: string): QueuedChange => (
    { id: `${operation}/upsert_flag:k`, operation_id: operation, target: 'upsert_flag:k', description: '', enqueued_at: 0, kind: 'upsert_flag', data: { key: 'k', color } });
  const event = (operation: string): ServerEvent => ({ operation_id: operation, flag: { kind: 0, data: { id: 'f', key: 'k', color: 'any' } } });

  it('an earlier one is not shown over the later', () => {
    // Of each thing only the last change sent is remembered.
    expect(extraChangedSince(event('one'), true, [flag('two', 'blue')], [])).toBe(true);
    expect(extraChangedSince(event('two'), true, [flag('two', 'blue')], [])).toBe(false);
  });

  it("someone else's shows, unless a change of ours still waits", () => {
    expect(extraChangedSince(event('theirs'), false, [flag('one', 'red')], [])).toBe(false);
    expect(extraChangedSince(event('theirs'), false, [], [flag('one', 'red')])).toBe(true);
    expect(extraChangedSince(event('one'), false, [], [flag('one', 'red')]), 'made in another tab, still in the queue they share').toBe(false);
    expect(extraChangedSince({ operation_id: 'x', row_deleted: { table_id: 't', row_id: 'k' } }, false, [], [flag('one', 'red')])).toBe(false);
  });
});
