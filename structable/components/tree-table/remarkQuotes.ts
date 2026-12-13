import { useEffect, type RefObject } from 'react';
import type { ApiRemark, RemarkTarget } from '../../types/table';

/**
 * Remarks on a chunk of a cell's text (a target's `quote`): the chunk is highlighted in the cell, with the CSS
 * Custom Highlight API (no change to the rendered text; browsers without it just show the cell's remark dot).
 */

type QuotedRemark = { rowId: string; colId: string; quote: string; kind: ApiRemark['kind'] };

const HIGHLIGHT_NAMES: Record<ApiRemark['kind'], string> = { comment: 'remark-quote-comment', note: 'remark-quote-note' };

/** The quote a remark has on a cell ('' = it is about the whole cell). */
export const remarkQuoteOn = (remark: Pick<ApiRemark, 'targets'>, rowId: string, colId: string): string =>
  remark.targets?.find((target: RemarkTarget) => target.row_id === rowId && target.column_id === colId)?.quote ?? '';

function quotedRemarks(cellRemarks: Record<string, ApiRemark[]>): QuotedRemark[] {
  const seen = new Set<string>();
  const quoted: QuotedRemark[] = [];
  for (const remark of Object.values(cellRemarks).flat()) {
    if (remark.resolved_at) continue;
    for (const target of remark.targets ?? []) {
      if (!target.quote) continue;
      const key = `${remark.id}:${target.row_id}:${target.column_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      quoted.push({ rowId: target.row_id, colId: target.column_id, quote: target.quote, kind: remark.kind });
    }
  }
  return quoted;
}

/** Where `needle` first appears in the text under `element` (across formatting), as a range. */
function textRange(element: Element, needle: string): Range | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    text += (node as Text).data;
  }
  const start = text.indexOf(needle);
  if (start < 0) return null;
  const end = start + needle.length;
  const range = document.createRange();
  let offset = 0;
  for (const node of nodes) {
    const nodeEnd = offset + node.data.length;
    if (start >= offset && start <= nodeEnd) range.setStart(node, start - offset);
    if (end >= offset && end <= nodeEnd) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = nodeEnd;
  }
  return null;
}

function highlightQuotes(root: HTMLElement, quotes: QuotedRemark[]): void {
  const ranges: Record<string, Range[]> = { comment: [], note: [] };
  for (const { rowId, colId, quote, kind } of quotes) {
    const cells = root.querySelectorAll(`td[data-row="${CSS.escape(rowId)}"][data-col="${CSS.escape(colId)}"]`);
    cells.forEach((cell) => {
      const range = textRange(cell, quote);
      if (range) ranges[kind].push(range);
    });
  }
  for (const kind of Object.keys(HIGHLIGHT_NAMES) as ApiRemark['kind'][]) {
    CSS.highlights.set(HIGHLIGHT_NAMES[kind], new Highlight(...ranges[kind]));
  }
}

/** Keeps the quoted chunks under `rootRef` highlighted while the table renders, scrolls and changes. */
export function useRemarkQuoteHighlights(rootRef: RefObject<HTMLElement | null>, cellRemarks: Record<string, ApiRemark[]>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof CSS === 'undefined' || !('highlights' in CSS)) return;
    const quotes = quotedRemarks(cellRemarks);
    const clear = () => Object.values(HIGHLIGHT_NAMES).forEach((name) => CSS.highlights.delete(name));
    if (quotes.length === 0) { clear(); return; }
    let frame = 0;
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => highlightQuotes(root, quotes));
    };
    refresh();
    // Rows come and go as the table scrolls (virtual rows) and re-renders: highlight again after each change.
    const observer = new MutationObserver(refresh);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clear(); };
  }, [rootRef, cellRemarks]);
}
