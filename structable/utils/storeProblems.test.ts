import { describe, expect, it } from 'vitest';
import { storeProblemOf } from './storeProblems';

describe('what the server says about its databases, in plain words', () => {
  it('names the items that only one database has, without their ids', () => {
    const problem = storeProblemOf(
      'DATA DIVERGENCE [list_data_rows]: 2 row(s) in store[postgres_neon] but missing from store[postgres_supabase], e.g. "Coffee, 12:18" (Z76FQfOi49M742PUgmH29), "Apple" (K5QIai2BEc3yyPw3cRGE7)',
    );
    expect(problem.kind).toBe('differing');
    expect(problem.title).toBe('2 items are in only one of the server’s two databases');
    expect(problem.reason).toBe('"Coffee, 12:18", "Apple". They are not lost: the server copies them to the other one.');
  });

  it('says how many more there are', () => {
    const problem = storeProblemOf('DATA DIVERGENCE [list_flags]: 9 flag(s) in store[a] but missing from store[b], e.g. "One" (x-1_a) and 8 more (see server log)');
    expect(problem.reason).toContain('"One" and 8 more. ');
  });

  it('tells different numbers of items', () => {
    const problem = storeProblemOf('DATA DIVERGENCE [list_data_rows]: store[postgres_supabase] total=924 vs store[postgres_neon] total=926');
    expect(problem).toMatchObject({ kind: 'differing', reason: 'One has 924 items of this table, the other 926. The server copies over what is missing.' });
  });

  it('says that a database takes no changes, and where they are', () => {
    const problem = storeProblemOf('patch_cell_at: store[postgres_supabase] refused: error returned from database: cannot execute INSERT in a read-only transaction');
    expect(problem.kind).toBe('refusing');
    expect(problem.reason).toContain('saved in the other one');
  });

  it('is calm about a slow one, and repeats the server’s words for anything else', () => {
    expect(storeProblemOf('list_flags: store[a] failed: pool timed out').kind).toBe('slow');
    expect(storeProblemOf('list_flags: store[a] failed: relation "flags" does not exist')).toMatchObject({
      kind: 'other', title: 'The server reports a problem with its data', reason: 'list_flags: store[a] failed: relation "flags" does not exist',
    });
  });
});
