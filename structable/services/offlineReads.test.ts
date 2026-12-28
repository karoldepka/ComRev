import { describe, expect, it } from 'vitest';
import { isCopyOf, readPathsOfTable, tableOfCopy } from './offlineReads';

describe('dropping the offline copies of a table no longer shared', () => {
  it('covers the table, what is under it, and the lists kept whole', () => {
    const paths = readPathsOfTable('plan');
    expect(paths).toEqual(['/tables/plan', '/remarks', '/flags', '/sharing', '/history']);
    const held = [
      'me /tables/plan',
      'me /tables/plan/data-rows?page=1',
      'me /tables/plan/custom-columns',
      'me /tables/plan/history?row_id=milk',
      'me /remarks',
      'me /flags',
      'me /sharing?table_id=tables&row_id=plan',
      'me /history?table_id=plan',
    ];
    for (const key of held) {
      expect(paths.some((path) => isCopyOf(key, `me ${path}`)), key).toBe(true);
    }
  });

  it('knows the table a copy is of, however it was read', () => {
    expect(['me /tables/plan', 'me /tables/plan/data-rows?page=1', 'me /tables/a%2Fb/custom-columns'].map((key) => tableOfCopy(key, 'me '))).toEqual(['plan', 'plan', 'a/b']);
    expect(['me /tables', 'me /remarks', 'you /tables/plan'].map((key) => tableOfCopy(key, 'me '))).toEqual([undefined, undefined, undefined]);
  });

  it('leaves other tables and other people’s copies', () => {
    expect(isCopyOf('me /tables/plans', 'me /tables/plan')).toBe(false);
    expect(isCopyOf('me /tables/plan-2/data-rows', 'me /tables/plan')).toBe(false);
    expect(isCopyOf('you /tables/plan', 'me /tables/plan')).toBe(false);
    expect(isCopyOf('me /remarks', 'me /tables/plan')).toBe(false);
  });
});
