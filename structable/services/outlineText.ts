import type { DataRow } from '../types/table';
import type { NodeClipboard } from './appClipboard';

/**
 * Text pasted from elsewhere (Workflowy, a Markdown or plain-text list, an email) as an outline: one node per
 * line, nested by indentation. List markers ("- ", "* ", "• ", "1. ", "a) ") and Markdown checkboxes are not
 * part of the name. Blank lines are skipped.
 */
export type OutlineItem = { name: string; children: OutlineItem[] };

/** Columns a tab counts as (a tab-indented list mixed with space-indented lines still nests sensibly). */
const TAB_WIDTH = 4;
const LIST_MARKER = /^(?:[-*+•◦▪‣]|\d{1,3}[.)]|[a-zA-Z][.)])\s+/;
const CHECKBOX = /^\[[ xX]\]\s+/;

function indentOf(line: string): number {
  let width = 0;
  for (const character of line) {
    if (character === ' ') width += 1;
    else if (character === '\t') width += TAB_WIDTH;
    else break;
  }
  return width;
}

function nameOf(line: string): string {
  return line.trim().replace(LIST_MARKER, '').replace(CHECKBOX, '').trim();
}

/** The outline in `text` (top-level items, each with its children). */
export function parseOutline(text: string): OutlineItem[] {
  const roots: OutlineItem[] = [];
  // Open items, outermost first, with the indentation they were written at.
  const open: { indent: number; item: OutlineItem }[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const name = nameOf(line);
    if (!name) continue;
    const indent = indentOf(line);
    while (open.length > 0 && open[open.length - 1].indent >= indent) open.pop();
    const item: OutlineItem = { name, children: [] };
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
  let next = 0;
  const add = (item: OutlineItem): string => {
    const id = `pasted${next++}`;
    const node: DataRow = { id, full_name: item.name, parent_child: [] };
    nodes.push(node);
    node['parent_child'] = item.children.map(add);
    return id;
  };
  const rootIds = roots.map(add);
  return { mode: 'copy', tableId, rootIds, nodes, when: Date.now() };
}
