import type { DataRow } from '../types/table';
import { htmlForOtherApps, markdownText, plainText } from '../utils/richText';
import { childIdsOf } from './rowTree';
import { toTsv } from './tsv';

/**
 * A table (or a zoomed node's subtree) as a file other apps read: a spreadsheet (CSV), a document (Markdown table
 * or list), an outliner (OPML, as Workflowy exports and imports it) or plain indented text (what Ctrl+V here reads
 * back as an outline). Nothing is locked in: every format keeps the tree, the ones with columns keep the values, and
 * all but plain text keep the notes; Markdown and OPML keep formatting and page links.
 */
export type ExportFormat = 'csv' | 'tsv' | 'markdown-table' | 'markdown-list' | 'opml' | 'text';

export const EXPORT_FORMATS: { format: ExportFormat; label: string; hint: string; extension: string; mime: string }[] = [
  { format: 'csv', label: 'CSV', hint: 'Google Sheets, Excel, Airtable: one row per node, a Level column for the tree', extension: 'csv', mime: 'text/csv' },
  { format: 'tsv', label: 'Tab-separated', hint: 'Pastes straight into a spreadsheet', extension: 'tsv', mime: 'text/tab-separated-values' },
  { format: 'markdown-table', label: 'Markdown table', hint: 'Notion, Affine, GitHub, Obsidian: the columns as a table', extension: 'md', mime: 'text/markdown' },
  { format: 'markdown-list', label: 'Markdown list', hint: 'Notion, Affine, Obsidian: the outline as nested bullets, completed nodes ticked', extension: 'md', mime: 'text/markdown' },
  { format: 'opml', label: 'OPML', hint: 'Workflowy, Dynalist, Logseq and other outliners; notes and column values go in each node’s note', extension: 'opml', mime: 'text/x-opml' },
  { format: 'text', label: 'Plain text', hint: 'Indented lines: pastes as an outline into Workflowy (and back here)', extension: 'txt', mime: 'text/plain' },
];

export type ExportColumn = { id: string; label: string };

export type ExportInput = {
  /** Every row of the table (a node is found among them by id). */
  rows: DataRow[];
  /** The zoomed node: only what is under it; null for the whole table. */
  rootId: string | null;
  /** The columns besides the name, in the order shown. */
  columns: ExportColumn[];
  nameLabel: string;
  /** A name as plain words. */
  nameOf: (row: DataRow) => string;
  cellText: (row: DataRow, columnId: string) => string;
  /** A name or value as stored, when it is text (it may hold formatting, pictures and page links). */
  richText: (row: DataRow, columnId: string | null) => string | undefined;
  /** The notes and comments on the node itself, as stored. */
  notesOf: (row: DataRow) => string[];
  isDone: (row: DataRow) => boolean;
};

type ExportNode = { row: DataRow; depth: number };

const idOf = (row: DataRow) => String(row['id'] ?? '');

/** The nodes in outline order with their depth (0 = top level); a node under two parents shows under both. */
export function outlineOrder(rows: DataRow[], rootId: string | null): ExportNode[] {
  const byId = new Map(rows.map((row) => [idOf(row), row]));
  const children = (row: DataRow) => childIdsOf(row).filter((id) => id !== idOf(row) && byId.has(id));
  const childIds = new Set(rows.flatMap(children));
  const root = rootId ? byId.get(rootId) : undefined;
  const tops = root ? children(root) : rows.filter((row) => !childIds.has(idOf(row))).map(idOf);
  const result: ExportNode[] = [];
  const visit = (id: string, depth: number, branch: Set<string>) => {
    const row = byId.get(id);
    if (!row || branch.has(id)) return;
    result.push({ row, depth });
    const inner = new Set(branch).add(id);
    for (const childId of children(row)) visit(childId, depth + 1, inner);
  };
  for (const id of tops) visit(id, 0, new Set(rootId ? [rootId] : []));
  return result;
}

/** How a format writes text that may be formatted. */
type TextStyle = 'words' | 'markdown';

const styledText = (style: TextStyle, stored: string | undefined, words: string): string =>
  (style === 'markdown' && stored !== undefined ? markdownText(stored) : words);

const notesText = (notes: string[], style: TextStyle): string => notes.map((note) => styledText(style, note, plainText(note))).join('\n');

function grid(nodes: ExportNode[], input: ExportInput, style: TextStyle): string[][] {
  const withLevel = nodes.some((node) => node.depth > 0);
  const withNotes = nodes.some(({ row }) => input.notesOf(row).length > 0);
  const header = [...(withLevel ? ['Level'] : []), input.nameLabel, ...input.columns.map((col) => col.label), ...(withNotes ? ['Notes'] : [])];
  const body = nodes.map(({ row, depth }) => [
    ...(withLevel ? [String(depth + 1)] : []),
    styledText(style, input.richText(row, null), input.nameOf(row)),
    ...input.columns.map((col) => styledText(style, input.richText(row, col.id), input.cellText(row, col.id))),
    ...(withNotes ? [notesText(input.notesOf(row), style)] : []),
  ]);
  return [header, ...body];
}

const CSV_NEEDS_QUOTES = /[",\n\r]/;
function toCsv(rows: string[][]): string {
  return rows.map((cells) => cells.map((cell) => (CSV_NEEDS_QUOTES.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',')).join('\r\n');
}

const markdownCell = (text: string) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
function toMarkdownTable(rows: string[][]): string {
  const [header, ...body] = rows;
  const line = (cells: string[]) => `| ${cells.map(markdownCell).join(' | ')} |`;
  return [line(header), `|${header.map(() => ' --- ').join('|')}|`, ...body.map(line)].join('\n');
}

const oneLine = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ').trim();

function toMarkdownList(nodes: ExportNode[], input: ExportInput): string {
  return nodes.flatMap(({ row, depth }) => {
    const indent = '  '.repeat(depth);
    const name = oneLine(styledText('markdown', input.richText(row, null), input.nameOf(row)));
    // A note belongs to its bullet: indented under it, as a quote (so it is not read as another item).
    const notes = notesText(input.notesOf(row), 'markdown');
    return [
      `${indent}- ${input.isDone(row) ? '[x] ' : ''}${name}`,
      ...(notes ? notes.split(/\r?\n/).map((line) => `${indent}  > ${line}`.trimEnd()) : []),
    ];
  }).join('\n');
}

function toText(nodes: ExportNode[], input: ExportInput): string {
  return nodes.map(({ row, depth }) => `${'  '.repeat(depth)}${oneLine(input.nameOf(row))}`).join('\n');
}

const xmlAttribute = (text: string) => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/\r?\n/g, '&#10;');

function toOpml(nodes: ExportNode[], input: ExportInput, title: string): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    `  <head><title>${xmlAttribute(title)}</title></head>`,
    '  <body>',
  ];
  const open: number[] = [];
  const close = (depth: number) => {
    while (open.length > 0 && open[open.length - 1] >= depth) lines.push(`${'  '.repeat(open.pop()! + 2)}</outline>`);
  };
  nodes.forEach(({ row, depth }, index) => {
    close(depth);
    const values = input.columns
      .map((col) => ({ label: col.label, text: input.cellText(row, col.id) }))
      .filter(({ text }) => text !== '')
      .map(({ label, text }) => `${label}: ${text}`);
    const note = [...input.notesOf(row).map(htmlForOtherApps), ...values].join('\n');
    const storedName = input.richText(row, null);
    const attributes = [
      `text="${xmlAttribute(oneLine(storedName === undefined ? input.nameOf(row) : htmlForOtherApps(storedName).replace(/<br\s*\/?>/gi, ' ')))}"`,
      ...(note ? [`_note="${xmlAttribute(note)}"`] : []),
      ...(input.isDone(row) ? ['_complete="true"'] : []),
    ].join(' ');
    const hasChildren = (nodes[index + 1]?.depth ?? -1) > depth;
    const indent = '  '.repeat(depth + 2);
    if (hasChildren) {
      lines.push(`${indent}<outline ${attributes}>`);
      open.push(depth);
    } else {
      lines.push(`${indent}<outline ${attributes}/>`);
    }
  });
  close(0);
  lines.push('  </body>', '</opml>');
  return lines.join('\n');
}

/** The export as text, and how many nodes it holds. */
export function exportOutline(format: ExportFormat, input: ExportInput, title: string): { text: string; count: number } {
  const nodes = outlineOrder(input.rows, input.rootId);
  const text = (() => {
    switch (format) {
      case 'csv': return toCsv(grid(nodes, input, 'words'));
      case 'tsv': return toTsv(grid(nodes, input, 'words'));
      case 'markdown-table': return toMarkdownTable(grid(nodes, input, 'markdown'));
      case 'markdown-list': return toMarkdownList(nodes, input);
      case 'opml': return toOpml(nodes, input, title);
      case 'text': return toText(nodes, input);
    }
  })();
  return { text, count: nodes.length };
}

/** A file name from the title (letters, digits, spaces, dashes and underscores kept). */
export function exportFileName(title: string, format: ExportFormat): string {
  const extension = EXPORT_FORMATS.find((entry) => entry.format === format)?.extension ?? 'txt';
  const base = title.normalize('NFKD').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${base || 'table'}.${extension}`;
}

/** Hand the text to the browser as a file to save (CSV gets a byte-order mark so Excel reads it as UTF-8). */
export function downloadExport(text: string, format: ExportFormat, fileName: string): void {
  const mime = EXPORT_FORMATS.find((entry) => entry.format === format)?.mime ?? 'text/plain';
  const blob = new Blob([format === 'csv' ? `﻿${text}` : text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
