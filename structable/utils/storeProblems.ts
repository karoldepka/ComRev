import { problemOf } from './problems';

/**
 * What the server says about one of its databases (it keeps everything in two), in plain words.
 * - `slow`: one did not answer; another one was asked instead.
 * - `refusing`: one takes no changes now; the change is in the other one.
 * - `differing`: a check found them different; the server copies over what is missing by itself.
 * - `other`: anything else, in the server's own words.
 */
export type StoreProblemKind = 'slow' | 'refusing' | 'differing' | 'other';
export type StoreProblem = { kind: StoreProblemKind; title: string; reason: string };

const READ_ONLY = /read-only transaction/i;
const MISSING_ROWS = /^DATA DIVERGENCE \[[^\]]*\]: (\d+) \S+ in store\[[^\]]*\] but missing from store\[[^\]]*\](?:, e\.g\. (.*))?$/s;
const DIFFERENT_TOTALS = /^DATA DIVERGENCE \[[^\]]*\]: store\[[^\]]*\] total=(\d+) vs store\[[^\]]*\] total=(\d+)/;

/** `"kawa" (Z76F…), "jabłko" (K5QI…) and 4 more (see server log)` without what is for the log: ids. */
const namesOnly = (sample: string) => sample.replace(/ \(see server log\)$/, '').replace(/" \([\w-]+\)/g, '"');

function missingRows(count: number, sample: string | undefined): StoreProblem {
  const title = count === 1 ? 'One item is in only one of the server’s two databases' : `${count} items are in only one of the server’s two databases`;
  const named = sample ? `${namesOnly(sample)}. ` : '';
  return { kind: 'differing', title, reason: `${named}They are not lost: the server copies them to the other one.` };
}

export function storeProblemOf(message: string): StoreProblem {
  if (READ_ONLY.test(message)) {
    return {
      kind: 'refusing',
      title: 'One of the server’s two databases takes no changes now',
      reason: 'Changes are saved in the other one, and copied over once it takes them again.',
    };
  }
  const missing = MISSING_ROWS.exec(message);
  if (missing) return missingRows(Number(missing[1]), missing[2]);
  const totals = DIFFERENT_TOTALS.exec(message);
  if (totals) {
    return {
      kind: 'differing',
      title: 'The server’s two databases differ',
      reason: `One has ${totals[1]} items of this table, the other ${totals[2]}. The server copies over what is missing.`,
    };
  }
  const { kind, reason } = problemOf(message);
  if (kind === 'connection') {
    return { kind: 'slow', title: 'One of the server’s databases is slow to answer', reason: 'Another one is asked instead.' };
  }
  return { kind: 'other', title: 'The server reports a problem with its data', reason };
}
