/** Where a text changed: the words that differ, with a little of the unchanged text around them. */
export type TextChange = { lead: string; removed: string; added: string; trail: string };

/** How much unchanged text is shown on each side of a change, and how much of a change itself. */
const CONTEXT_CHARS = 40;
const CHANGED_CHARS = 200;

const lengthOf = (words: string[]) => words.reduce((sum, word) => sum + word.length, 0);

/** The last words of `words` that fit (after "…" when some are left out). */
function tail(words: string[]): string {
  let start = words.length;
  while (start > 0 && lengthOf(words.slice(start - 1)) <= CONTEXT_CHARS) start -= 1;
  return (start > 0 ? '…' : '') + words.slice(start).join('');
}

/** The first words of `words` that fit (before "…" when some are left out). */
function head(words: string[]): string {
  let end = 0;
  while (end < words.length && lengthOf(words.slice(0, end + 1)) <= CONTEXT_CHARS) end += 1;
  return words.slice(0, end).join('') + (end < words.length ? '…' : '');
}

function shortened(text: string): string {
  const signs = [...text];
  return signs.length > CHANGED_CHARS ? `${signs.slice(0, CHANGED_CHARS - 1).join('')}…` : text;
}

/** What differs between two versions of a text, by whole words (so a long text's edit at its end is still seen). */
export function changeBetween(before: string, after: string): TextChange {
  const old = before.match(/\s+|\S+/g) ?? [];
  const now = after.match(/\s+|\S+/g) ?? [];
  const shortest = Math.min(old.length, now.length);
  let same = 0;
  while (same < shortest && old[same] === now[same]) same += 1;
  let sameAtEnd = 0;
  while (sameAtEnd < shortest - same && old[old.length - 1 - sameAtEnd] === now[now.length - 1 - sameAtEnd]) sameAtEnd += 1;
  return {
    lead: tail(now.slice(0, same)),
    removed: shortened(old.slice(same, old.length - sameAtEnd).join('')),
    added: shortened(now.slice(same, now.length - sameAtEnd).join('')),
    trail: head(now.slice(now.length - sameAtEnd)),
  };
}
