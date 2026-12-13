import { imageLinkPattern } from '../../services/fileStore';
import { plainText } from '../../utils/richText';

/** How the text is looked for (Google Sheets' Find and replace options). */
export type FindOptions = { matchCase: boolean; wholeCell: boolean; regex: boolean };

export type FindPattern = { pattern: RegExp } | { error: string };

/** The search as a pattern (null: nothing to look for), or why it is not one (an unfinished regular expression). */
export function findPattern(query: string, options: FindOptions): FindPattern | null {
  if (!query) return null;
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return { pattern: new RegExp(options.wholeCell ? `^(?:${source})$` : source, options.matchCase ? 'g' : 'gi') };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Parts of cell text that are never searched or replaced: formatting tags and image links (`![name](files/id)`),
 * so a search for "b" or "files" cannot break them.
 */
const protectedParts = (): RegExp => new RegExp(`(<[^>]+>|${imageLinkPattern().source})`, 'g');

/** The text split into searchable parts (even indexes) and protected ones (odd indexes). */
function parts(text: string): string[] {
  const pieces: string[] = [];
  let end = 0;
  for (const match of text.matchAll(protectedParts())) {
    pieces.push(text.slice(end, match.index), match[0]);
    end = match.index + match[0].length;
  }
  pieces.push(text.slice(end));
  return pieces;
}

const countIn = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].filter((match) => match[0] !== '' || text === '').length;

/** How many times the pattern occurs in a cell's text (a whole-cell search: 1 or 0). */
export function countMatches(text: string, pattern: RegExp, options: FindOptions): number {
  if (options.wholeCell) return countIn(plainText(text).trim(), pattern) > 0 ? 1 : 0;
  return parts(text).reduce((count, part, index) => (index % 2 === 0 ? count + countIn(part, pattern) : count), 0);
}

/**
 * The text with every match replaced. Without "regular expression" the replacement is taken as typed (a `$` is a
 * `$`); with it, `$1`… insert the groups. A whole-cell match replaces the cell's text (its formatting too).
 */
export function replaceMatches(text: string, pattern: RegExp, replacement: string, options: FindOptions): string {
  const literal = options.regex ? replacement : replacement.replace(/\$/g, '$$$$');
  if (options.wholeCell) {
    const plain = plainText(text).trim();
    return countIn(plain, pattern) > 0 ? plain.replace(pattern, literal) : text;
  }
  return parts(text).map((part, index) => (index % 2 === 0 ? part.replace(pattern, literal) : part)).join('');
}
