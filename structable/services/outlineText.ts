import type { DataRow } from '../types/table';
import { textFromHtml } from '../utils/richText';
import type { NodeClipboard } from './appClipboard';

/**
 * Text pasted from elsewhere (Workflowy, a Markdown or plain-text list, an email) as an outline: one node per
 * line, nested by indentation. List markers ("- ", "* ", "• ", "1. ", "a) ") and Markdown checkboxes are not
 * part of the name (a ticked box marks the node complete). Blank lines are skipped. OPML (Workflowy's, or any
 * outliner's export) is read as its outline elements, with their notes, formatting and links.
 */
export type OutlineItem = { name: string; note?: string; done?: boolean; children: OutlineItem[] };

/** When a node was marked complete (the same field the table's Mark complete writes). */
const WHEN_DONE_FIELD = 'when_done';

/** Columns a tab counts as (a tab-indented list mixed with space-indented lines still nests sensibly). */
const TAB_WIDTH = 4;
const LIST_MARKER = /^(?:[-*+•◦▪‣]|\d{1,3}[.)]|[a-zA-Z][.)])\s+/;
const CHECKBOX = /^\[[ xX]\]\s+/;
const TICKED = /^\[[xX]\]\s+/;

function indentOf(line: string): number {
  let width = 0;
  for (const character of line) {
    if (character === ' ') width += 1;
    else if (character === '\t') width += TAB_WIDTH;
    else break;
  }
  return width;
}

function itemOf(line: string): OutlineItem {
  const withoutMarker = line.trim().replace(LIST_MARKER, '');
  const done = TICKED.test(withoutMarker);
  return { name: withoutMarker.replace(CHECKBOX, '').trim(), ...(done ? { done } : {}), children: [] };
}

const looksLikeOpml = (text: string) => /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<opml[\s>]/i.test(text);

/** The outline elements of an OPML document (null when it is not one; the browser's XML parser reads it). */
function parseOpml(text: string): OutlineItem[] | null {
  if (!looksLikeOpml(text) || typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const body = doc.querySelector('opml > body');
  if (!body || doc.querySelector('parsererror')) return null;
  const read = (parent: Element): OutlineItem[] => [...parent.children]
    .filter((element) => element.tagName.toLowerCase() === 'outline')
    .flatMap((element) => {
      const name = textFromHtml((element.getAttribute('text') ?? element.getAttribute('title') ?? '').trim());
      const note = textFromHtml((element.getAttribute('_note') ?? '').trim());
      const children = read(element);
      // A nameless outline element still holds its children (they move up a level), and may hold a note.
      if (!name && !note) return children;
      const done = element.getAttribute('_complete') === 'true';
      return [{ name, ...(note ? { note } : {}), ...(done ? { done } : {}), children }];
    });
  return read(body);
}

/** The outline in `text` (top-level items, each with its children). */
export function parseOutline(text: string): OutlineItem[] {
  const opml = parseOpml(text);
  if (opml) return opml;
  const roots: OutlineItem[] = [];
  // Open items, outermost first, with the indentation they were written at.
  const open: { indent: number; item: OutlineItem }[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const item = itemOf(line);
    if (!item.name) continue;
    const indent = indentOf(line);
    while (open.length > 0 && open[open.length - 1].indent >= indent) open.pop();
    (open.length > 0 ? open[open.length - 1].item.children : roots).push(item);
    open.push({ indent, item });
  }
  return roots;
}

export function countOutline(items: OutlineItem[]): number {
  return items.reduce((count, item) => count + 1 + countOutline(item.children), 0);
}

/**
 * The outline as copied nodes, so it is pasted like nodes copied in the app (fresh ids are given then).
 * Null when the text has no line with a name.
 */
export function outlineClipboard(text: string, tableId: string): NodeClipboard | null {
  const roots = parseOutline(text);
  if (roots.length === 0) return null;
  const nodes: DataRow[] = [];
  const notes: Record<string, string> = {};
  let next = 0;
  const whenDone = new Date().toISOString();
  const add = (item: OutlineItem): string => {
    const id = `pasted${next++}`;
    const node: DataRow = { id, full_name: item.name, parent_child: [], ...(item.done ? { [WHEN_DONE_FIELD]: whenDone } : {}) };
    nodes.push(node);
    if (item.note) notes[id] = item.note;
    node['parent_child'] = item.children.map(add);
    return id;
  };
  const rootIds = roots.map(add);
  return { mode: 'copy', tableId, rootIds, nodes, when: Date.now(), ...(Object.keys(notes).length > 0 ? { notes } : {}) };
}
