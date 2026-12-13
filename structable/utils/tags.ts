/**
 * Tags in text, as in Workflowy: `#word` or `@person`, at the start or after a space or bracket (so an e-mail
 * address or a "C#" is not one). Letters of any language, digits, `_` and `-`.
 */
const tagPattern = () => /(^|[\s([{])([#@][\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu;

export type TextPart = { text: string } | { tag: string };

export const hasTags = (text: string): boolean => tagPattern().test(text);

/** The text as plain parts and tags, in order (joined back, they give the text). */
export function splitTags(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(tagPattern())) {
    const tagStart = match.index + match[1].length;
    if (tagStart > end) parts.push({ text: text.slice(end, tagStart) });
    parts.push({ tag: match[2] });
    end = tagStart + match[2].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
