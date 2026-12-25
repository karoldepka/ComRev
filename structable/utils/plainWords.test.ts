import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { plainWords } from './plainWords';

type Case = { about: string; text: string; words: string };
/** The databases' `plain_words` is tested on the same (backend_rs/src/store/tests_filters.rs). */
const cases = JSON.parse(readFileSync(new URL('../../sync_model/cases/plain_words.json', import.meta.url), 'utf8')) as Case[];

describe('the words of a cell’s text, as the filters read them', () => {
  it.each(cases)('$about', ({ text, words }) => {
    expect(plainWords(text)).toBe(words);
  });
});
