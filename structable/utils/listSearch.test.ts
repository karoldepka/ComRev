import { describe, expect, it } from 'vitest';
import { matchRanges, mistakesForgiven, named, piecesLeftIntact, plainLetters, searchList, wordsOf } from './listSearch';

const found = (names: string[], query: string) => searchList(names, query, (name) => named(name));
const marked = (text: string, query: string, closest = true) => matchRanges(text, query, closest).map(({ from, to }) => text.slice(from, to));

describe('what fits as typed', () => {
  const people = ['Jan Kowalski', 'Anna Nowak', 'Settings', 'Move into…'];
  it('is found by the typed text anywhere in a name, in any case', () => {
    expect(found(people, 'SKI')).toEqual({ items: ['Jan Kowalski'], closest: false });
  });
  it('…and by the beginnings of its words, in any order', () => {
    expect(found(people, 'kow jan').items).toEqual(['Jan Kowalski']);
    expect(found(people, 'mo in').items).toEqual(['Move into…']);
  });
  it('is found in the middle of a word only where the entry is a name', () => {
    expect(searchList(['Copy', 'Uncopy'], 'copy', (name) => ({ words: wordsOf(name) })).items).toEqual(['Copy']);
  });
  it('is everything when nothing is typed', () => {
    expect(found(people, '  ')).toEqual({ items: people, closest: false });
  });
  it('is all that shows: a near miss does not join it', () => {
    expect(found(['Note', 'Node'], 'note')).toEqual({ items: ['Note'], closest: false });
  });
});

describe('typing mistakes', () => {
  it('forgives a letter missing, extra, wrong, or two swapped', () => {
    for (const typed of ['delte', 'deleete', 'delite', 'deelte', 'edlete']) expect(found(['Copy', 'Delete'], typed)).toEqual({ items: ['Delete'], closest: true });
  });
  it('forgives them in a word still being typed', () => {
    expect(found(['Settings', 'Themes'], 'setitn')).toEqual({ items: ['Settings'], closest: true });
  });
  it('forgives none in a short word, one from 4 letters, two from 8, none with a digit', () => {
    expect(['abc', 'abcd', 'abcdefg', 'abcdefgh', '2025', 'q4plan'].map(mistakesForgiven)).toEqual([0, 1, 1, 2, 0, 0]);
    expect(found(['Budget 2026'], '2025').items).toEqual([]);
    expect(found(['Tab'], 'tob').items).toEqual([]);
    expect(found(['Permissions'], 'premisions').items).toEqual(['Permissions']);
  });
  it('shows only those the fewest mistakes away, in the order of the list', () => {
    expect(found(['Persimmon', 'Permission', 'Permissions'], 'permision')).toEqual({ items: ['Permission', 'Permissions'], closest: true });
  });
  it('needs every typed word', () => {
    expect(found(['Money amount', 'Money'], 'mony amuont')).toEqual({ items: ['Money amount'], closest: true });
    expect(found(['Money amount'], 'mony zebra')).toEqual({ items: [], closest: false });
  });
  it('says nothing is close when nothing is', () => {
    expect(found(['Copy', 'Delete'], 'zebra')).toEqual({ items: [], closest: false });
  });
});

describe('accents', () => {
  it('do not matter, either way', () => {
    expect(found(['Żółć', 'Łódź'], 'zolc')).toEqual({ items: ['Żółć'], closest: false });
    expect(found(['Lodz'], 'łódź').items).toEqual(['Lodz']);
    expect(wordsOf('Zażółć gęślą'.normalize('NFD'))).toEqual(['zazolc', 'gesla']);
  });
  it('leave every letter where it is, and other scripts alone', () => {
    expect(plainLetters('Ąb ŁŃ 한글 日本')).toBe('ab ln 한글 日本');
  });
});

describe('what is marked', () => {
  it('is the typed text, everywhere it is', () => {
    expect(marked('Note of notes', 'note')).toEqual(['Note', 'note']);
    expect(marked('Kraków', 'krako')).toEqual(['Krakó']);
  });
  it('is, for the closest, the words taken for the typed ones', () => {
    expect(marked('Delete the row', 'delte')).toEqual(['Delete']);
    expect(marked('Amount of money', 'mony amuont')).toEqual(['Amount', 'money']);
  });
  it('is nothing in a text that does not have it, unless it is said to be a closest one', () => {
    expect(marked('Node', 'note', false)).toEqual([]);
  });
});

describe('the pieces a server is asked for', () => {
  /** Every text one mistake away from `word`. */
  const mistyped = (word: string) => {
    const at = [...Array(word.length + 1).keys()];
    return [...new Set(at.flatMap((i) => [
      word.slice(0, i) + word.slice(i + 1), `${word.slice(0, i)}x${word.slice(i)}`, `${word.slice(0, i)}x${word.slice(i + 1)}`,
      word.slice(0, i) + word.charAt(i + 1) + word.charAt(i) + word.slice(i + 2),
    ]))].filter((typed) => typed !== word);
  };
  it('leave no name out that is one mistake away', () => {
    for (const word of ['note', 'money', 'receive', 'permission', 'kowalski']) {
      for (const typed of mistyped(word)) {
        if (!found([word], typed).closest) continue;
        expect(piecesLeftIntact(typed).some((piece) => word.includes(piece)), `${typed} → ${word}`).toBe(true);
      }
    }
  });
  it('are of the longest word, which leaves the fewest names to compare', () => {
    expect(piecesLeftIntact('the recieve')).toEqual(['reci', 'eve', 'receive']);
    expect(piecesLeftIntact('q4')).toEqual(['q4']);
    expect(piecesLeftIntact('…')).toEqual([]);
  });
});
