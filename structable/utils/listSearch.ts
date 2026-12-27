/**
 * How every searchable list finds its entries (docs/search.md): those that fit what was typed; only when none does,
 * those the fewest typing mistakes away. Filters of a table and Find and replace do not use it: they stay exact.
 */
import distance from 'damerau-levenshtein';

/** What an entry is found by. */
export type SearchedIn = {
  /** Its words (`wordsOf`): a typed word fits one by starting it. */
  words: readonly string[];
  /** A name (`plainLetters`): the typed text fits anywhere in it too. */
  name?: string;
};

export type Found<Item> = {
  /** In the order of the list. */
  items: Item[];
  /** None fits as typed: these are the closest ones. */
  closest: boolean;
};

/** Letters with a stroke, which Unicode does not take apart into a letter and its accent. */
const STROKED: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd' };
const plainLetter = (letter: string) => STROKED[letter] ?? (/\p{Script=Latin}/u.test(letter) ? letter.normalize('NFD').charAt(0) : letter);

/** A text as it is compared: lower case, Latin letters without their accents; every letter stays where it is. */
export function plainLetters(text: string): string {
  return text.toLowerCase().replace(/[^\x00-\x7f]/g, plainLetter);
}

const splitWords = (text: string) => text.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words of a text, as they are compared: "Add sub-item" → add, sub, item. */
export const wordsOf = (text: string): string[] => splitWords(text).map(plainLetters);

/** An entry found by its name (or several texts that name it). */
export function named(...texts: (string | null | undefined)[]): SearchedIn {
  const name = plainLetters(texts.filter(Boolean).join(' ').normalize('NFC'));
  // Taken apart only when needed: most names of a long list are ruled out by a look at the whole text.
  return { name, get words() { return splitWords(name); } };
}

/** How many mistakes are forgiven in a typed word: a short one, or one with a digit, would soon mean something else. */
export function mistakesForgiven(typed: string): number {
  if (typed.length < 4 || /\p{N}/u.test(typed)) return 0;
  return typed.length < 8 ? 1 : 2;
}

/** A quick no: one mistake accounts for one letter that `word` does not have at its beginning, never for more. */
function isTooFar(typed: string, word: string, most: number): boolean {
  const beginning = word.slice(0, typed.length + most);
  let missing = 0;
  for (const letter of typed) if (!beginning.includes(letter) && ++missing > most) return true;
  return false;
}

type Start = { mistakes: number; length: number };
const TOO_FAR: Start = { mistakes: Infinity, length: 0 };

/** The beginning of `word` that `typed` comes closest to (the word may still be being typed), the longest of equals. */
function closestStart(typed: string, word: string): Start {
  if (word.startsWith(typed)) return { mistakes: 0, length: typed.length };
  const most = mistakesForgiven(typed);
  let closest = TOO_FAR;
  if (most === 0 || isTooFar(typed, word, most)) return closest;
  for (let length = Math.min(word.length, typed.length + most); length >= typed.length - most; length--) {
    const mistakes = distance(typed, word.slice(0, length)).steps;
    if (mistakes <= most && mistakes < closest.mistakes) closest = { mistakes, length };
  }
  return closest;
}

/** Tells how many mistakes `typed` is from the closest of some words; a word met again is not compared again. */
function comparing(typed: string): (words: readonly string[]) => number {
  const known = new Map<string, number>();
  const mistakesTo = (word: string) => {
    const before = known.get(word);
    if (before !== undefined) return before;
    const { mistakes } = closestStart(typed, word);
    known.set(word, mistakes);
    return mistakes;
  };
  return (words) => words.reduce((fewest, word) => Math.min(fewest, mistakesTo(word)), Infinity);
}

function fits(entry: SearchedIn, typed: string, terms: readonly string[]): boolean {
  const { name } = entry;
  if (name?.includes(typed)) return true;
  if (terms.length === 0 || (name !== undefined && !terms.every((term) => name.includes(term)))) return false;
  const { words } = entry;
  return terms.every((term) => words.some((word) => word.startsWith(term)));
}

/** The entries of a list to show for what was typed in its search box (nothing typed: all). */
export function searchList<Item>(items: readonly Item[], query: string, searchedIn: (item: Item) => SearchedIn): Found<Item> {
  const typed = plainLetters(query).trim();
  if (!typed) return { items: [...items], closest: false };
  const terms = wordsOf(query);
  const places = items.map(searchedIn);
  const fitting = items.filter((_, index) => fits(places[index]!, typed, terms));
  if (fitting.length > 0 || !terms.some((term) => mistakesForgiven(term) > 0)) return { items: fitting, closest: false };
  const comparisons = terms.map(comparing);
  const mistakes = places.map(({ words }) => comparisons.reduce((sum, mistakesIn) => (sum === Infinity ? sum : sum + mistakesIn(words)), 0));
  const fewest = mistakes.reduce((least, count) => Math.min(least, count), Infinity);
  if (fewest === Infinity) return { items: [], closest: false };
  return { items: items.filter((_, index) => mistakes[index] === fewest), closest: true };
}

export type TextRange = { from: number; to: number };

/** Every place where `text` has the typed text. */
function occurrences(text: string, typed: string): TextRange[] {
  const ranges: TextRange[] = [];
  for (let at = text.indexOf(typed); at >= 0; at = text.indexOf(typed, at + typed.length)) ranges.push({ from: at, to: at + typed.length });
  return ranges;
}

/** The beginning of the word of `text` that `term` comes closest to. */
function closestWord(text: string, term: string): TextRange | undefined {
  let closest = TOO_FAR;
  let from = 0;
  for (const { 0: word, index } of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const start = closestStart(term, word);
    if (start.mistakes < closest.mistakes) { closest = start; from = index; }
  }
  return closest === TOO_FAR ? undefined : { from, to: from + closest.length };
}

/**
 * What to mark in a found name, so that it shows why it was found: the typed text, or (`closest`: nothing fits as
 * typed) the beginnings of the words that were taken for the typed ones.
 */
export function matchRanges(text: string, query: string, closest = false): TextRange[] {
  const typed = plainLetters(query).trim();
  if (!typed) return [];
  const plain = plainLetters(text);
  const exact = occurrences(plain, typed);
  if (exact.length > 0 || !closest) return exact;
  const ranges = wordsOf(query).flatMap((term) => closestWord(plain, term) ?? []).sort((a, b) => a.from - b.from);
  return ranges.filter(({ from }, index) => index === 0 || from >= ranges[index - 1]!.to);
}

/**
 * Pieces to ask a server for that only knows "contains": a name within the forgiven mistakes has at least one of them.
 * One mistake spoils one half of a word, never both, unless it swaps the two letters where the halves meet: that is a
 * piece too. (Of two mistakes in a long word, one may be such a swap and be missed.)
 */
export function piecesLeftIntact(query: string): string[] {
  // As typed: the server does not take the accents away.
  const longest = splitWords(query.toLowerCase()).reduce((long, word) => (word.length > long.length ? word : long), '');
  if (!longest) return [];
  const count = mistakesForgiven(longest) + 1;
  const cut = (index: number) => Math.round((longest.length * index) / count);
  const pieces = Array.from({ length: count }, (_, index) => longest.slice(cut(index), cut(index + 1)));
  const swapped = pieces.slice(1).map((piece, index) => {
    const before = pieces[index]!;
    return before.slice(0, -1) + piece.charAt(0) + before.slice(-1) + piece.slice(1);
  });
  return [...new Set([...pieces, ...swapped])];
}
