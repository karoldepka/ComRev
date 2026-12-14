/**
 * Other words people search actions by, keyed by a word of the action's name (lowercase): "add sub-item" finds
 * Add child, "remove" finds Delete. Applies to every searchable menu, whatever the rest of the label says
 * ("Move 3 nodes into…" too). A button can add its own words with a `data-keywords` attribute.
 */
const ACTION_SYNONYMS: Record<string, string[]> = {
  add: ['new', 'create', 'insert', 'append'],
  child: ['sub-item', 'subitem', 'sub-node', 'subtask', 'nested', 'inside', 'under', 'indent'],
  sub: ['child', 'children', 'nested', 'subtask', 'allowed'],
  sibling: ['next', 'after', 'below', 'same level', 'new line'],
  existing: ['link', 'reuse', 'attach'],
  delete: ['remove', 'trash', 'erase', 'drop', 'discard'],
  move: ['reparent', 'relocate', 'drag', 'put into'],
  into: ['under', 'inside', 'parent'],
  copy: ['duplicate', 'clone', 'clipboard'],
  duplicate: ['copy', 'clone', 'repeat'],
  cut: ['clipboard', 'move'],
  paste: ['clipboard', 'insert'],
  share: ['invite', 'access', 'permission', 'collaborate', 'grant'],
  complete: ['done', 'finish', 'check', 'tick', 'close', 'resolve'],
  incomplete: ['undone', 'reopen', 'uncheck'],
  zoom: ['focus', 'drill', 'open', 'enter', 'only'],
  timer: ['time', 'track', 'clock', 'stopwatch', 'pomodoro'],
  note: ['memo', 'annotation', 'remark', 'private'],
  comment: ['discuss', 'reply', 'remark', 'feedback', 'question'],
  flag: ['mark', 'highlight', 'label', 'tag', 'color'],
  properties: ['info', 'details', 'metadata', 'created', 'modified', 'advanced'],
  hide: ['collapse', 'conceal', 'remove from view'],
  show: ['unhide', 'reveal', 'display'],
  sort: ['order', 'arrange', 'ascending', 'descending'],
  filter: ['search', 'where', 'only'],
  column: ['field', 'property', 'attribute'],
  rename: ['edit', 'title', 'name'],
  open: ['go', 'navigate', 'view'],
  table: ['view', 'sheet', 'grid', 'list'],
  class: ['type', 'kind', 'category'],
  classes: ['type', 'kind', 'category'],
  freeze: ['pin', 'lock', 'sticky'],
  unfreeze: ['unpin', 'unlock'],
  restore: ['undelete', 'recover', 'bin', 'trash'],
};

/** Lowercase words of a text: "Add sub-item" → add, sub, item. */
export function wordsOf(text: string): string[] {
  return text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The words an action is found by: its name's, their synonyms', and its own extra keywords. */
export function actionSearchWords(name: string, extraKeywords = ''): string[] {
  const nameWords = wordsOf(name);
  const synonyms = nameWords.flatMap((word) => ACTION_SYNONYMS[word] ?? []);
  // "sub-item" is also found as "subitem".
  const joined = [...synonyms, extraKeywords].flatMap((phrase) => phrase.includes('-') ? [phrase.replace(/-/g, '')] : []);
  return [...nameWords, ...wordsOf([...synonyms, ...joined, extraKeywords].join(' '))];
}
