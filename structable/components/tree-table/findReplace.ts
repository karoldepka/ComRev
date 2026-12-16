import { imageLinkPattern } from '../../services/fileStore';
import { canFormat, dropEmptyFormatting, formattedContent, hasFormatting, plainText, storedText } from '../../utils/richText';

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
 * Parts of cell text that are never searched or replaced: image links (`![name](files/id)`) and the address of a
 * page link (`[title](https://…)`, only its title shows), so a search for "files" or "com" cannot break them.
 */
const protectedParts = (): RegExp => new RegExp(`${imageLinkPattern().source}|(?<=\\])\\(https?://[^)\\s]+\\)`, 'g');

/** One replacement: the characters from `start` to `end` become `text`. */
type TextEdit = { start: number; end: number; text: string };

/** `$1`, `$&`, `$<name>` and `$$` of a replacement filled in from a match (as String.replace does). */
function expandGroups(template: string, match: RegExpMatchArray): string {
  return template.replace(/\$(\$|&|[1-9]\d?|<([^>]*)>)/g, (sign, key: string, name?: string) => {
    if (key === '$') return '$';
    if (key === '&') return match[0];
    if (name !== undefined) return match.groups ? match.groups[name] ?? '' : sign;
    if (Number(key) < match.length) return match[Number(key)] ?? '';
    // "$12" with fewer than 12 groups: group 1, then a "2".
    return key.length === 2 && Number(key[0]) < match.length ? `${match[Number(key[0])] ?? ''}${key[1]}` : sign;
  });
}

/** The replacements of every match in `text` (an empty match only where the whole text is empty). */
function editsIn(text: string, pattern: RegExp, replacement: string, options: FindOptions): TextEdit[] {
  const edits: TextEdit[] = [];
  const findIn = (start: number, end: number) => {
    // A non-breaking space (the browser types them next to formatting) is a space to who searches.
    const part = text.slice(start, end).replace(/ /g, ' ');
    for (const match of part.matchAll(pattern)) {
      if (match[0] === '' && text !== '') continue;
      const at = start + (match.index ?? 0);
      edits.push({ start: at, end: at + match[0].length, text: options.regex ? expandGroups(replacement, match) : replacement });
    }
  };
  let from = 0;
  for (const match of text.matchAll(protectedParts())) {
    findIn(from, match.index ?? 0);
    from = (match.index ?? 0) + match[0].length;
  }
  findIn(from, text.length);
  return edits;
}

const applyEdits = (text: string, edits: TextEdit[]): string =>
  edits.reduceRight((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);

/** The text nodes of formatted text, line by line: what reads as one word may be spread over several ("bo<b>ld</b>"). */
function linesOf(content: HTMLElement): Text[][] {
  const lines: Text[][] = [[]];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) lines[lines.length - 1].push(node);
    else if (node.nodeName === 'BR') lines.push([]);
  }
  return lines.filter((line) => line.length > 0);
}

/** The edits of a line made in its text nodes: new text takes the formatting of the first character it replaces. */
function applyEditsToNodes(nodes: Text[], edits: TextEdit[]): void {
  let offset = 0;
  const spans = nodes.map((node) => ({ node, start: offset, end: (offset += node.length) }));
  for (const edit of [...edits].reverse()) {
    const touched = spans.filter((span) => span.end > edit.start && span.start < edit.end);
    for (const span of [...touched].reverse()) {
      const start = Math.max(edit.start, span.start) - span.start;
      const end = Math.min(edit.end, span.end) - span.start;
      span.node.replaceData(start, end - start, span === touched[0] ? edit.text : '');
    }
  }
}

/** Cell text with every match replaced, and how many there were. Formatting, pictures and links are kept. */
function replaceIn(text: string, pattern: RegExp, replacement: string, options: FindOptions): { text: string; count: number } {
  if (!canFormat() || !hasFormatting(text)) {
    const edits = editsIn(text, pattern, replacement, options);
    return { text: applyEdits(text, edits), count: edits.length };
  }
  // Formatted text is HTML: matched and replaced as the words it shows, never in its tags or entities (`&amp;`).
  const content = formattedContent(text);
  let count = 0;
  for (const nodes of linesOf(content)) {
    const edits = editsIn(nodes.map((node) => node.data).join(''), pattern, replacement, options);
    applyEditsToNodes(nodes, edits);
    count += edits.length;
  }
  if (count === 0) return { text, count };
  dropEmptyFormatting(content);
  return { text: storedText(content), count };
}

/** The words of a cell searched as a whole; null when it also holds a picture (then no text is all of it). */
const wholeText = (text: string): string | null => (imageLinkPattern().test(text) ? null : plainText(text).trim());

const matchesWhole = (whole: string | null, pattern: RegExp): whole is string =>
  whole !== null && [...whole.matchAll(pattern)].some((match) => match[0] !== '' || whole === '');

/** How many times the pattern occurs in a cell's text (a whole-cell search: 1 or 0). */
export function countMatches(text: string, pattern: RegExp, options: FindOptions): number {
  if (options.wholeCell) return matchesWhole(wholeText(text), pattern) ? 1 : 0;
  return replaceIn(text, pattern, '', options).count;
}

/**
 * The text with every match replaced. Without "regular expression" the replacement is taken as typed (a `$` is a
 * `$`); with it, `$1`… insert the groups. A whole-cell match replaces the cell's text (its formatting too).
 */
export function replaceMatches(text: string, pattern: RegExp, replacement: string, options: FindOptions): string {
  if (!options.wholeCell) return replaceIn(text, pattern, replacement, options).text;
  const whole = wholeText(text);
  return matchesWhole(whole, pattern) ? applyEdits(whole, editsIn(whole, pattern, replacement, options)) : text;
}
