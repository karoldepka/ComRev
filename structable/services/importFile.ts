/**
 * A file brought into a table (Sheets' File → Import, Airtable's CSV import): a spreadsheet's rows (CSV, TSV) become
 * nodes, each file column going into a column of the table (matched by name), a new column, or nowhere; an outline
 * (OPML, Markdown or text list) becomes nodes nested as in the file. Either way the nodes are pasted as copied nodes
 * (services/appClipboard.ts), so they are shown at once, queued, and undone in one step.
 */
import type { DataRow } from '../types/table';
import type { NodeClipboard } from './appClipboard';
import { parseTypedNumber } from './numberInput';
import { outlineClipboard } from './outlineText';
import { parseDelimited } from './tsv';

export type ImportFormat = 'csv' | 'tsv' | 'outline';

/** Files the import takes. */
export const IMPORT_FILE_TYPES = '.csv,.tsv,.tab,.txt,.md,.markdown,.opml,.xml,text/csv,text/tab-separated-values,text/plain,text/markdown';

/** Where a file column goes: a column of the table (its id), a new column (named as the header), or nowhere. */
export type ImportTarget = { kind: 'column'; columnId: string } | { kind: 'new' } | { kind: 'skip' };

export type ImportColumn = { id: string; label: string };

const NAME_COLUMN_ID = 'full_name';
/** Headers that mean the node's name when no column of the table has that name. */
const NAME_HEADERS = new Set(['name', 'full name', 'title', 'item', 'task', 'node']);

/** How the file is read: by its extension, else by its content (a tab in the first line: TSV; a comma or semicolon: CSV). */
export function importFormatOf(fileName: string, text: string): ImportFormat {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  if (extension === 'csv') return 'csv';
  if (extension === 'tsv' || extension === 'tab') return 'tsv';
  if (['opml', 'xml', 'md', 'markdown'].includes(extension)) return 'outline';
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.includes('\t')) return 'tsv';
  return 'outline';
}

/** Commas or semicolons between a CSV's cells (Excel writes semicolons where a comma is the decimal separator). */
export function csvDelimiterOf(text: string): ',' | ';' {
  const firstLine = (text.split(/\r?\n/, 1)[0] ?? '').replace(/"[^"]*"/g, '');
  const count = (character: string) => firstLine.split(character).length - 1;
  return count(';') > count(',') ? ';' : ',';
}

/** The rows of cells of a CSV or TSV file (blank lines left out, every row as long as the longest). */
export function importRows(text: string, format: Exclude<ImportFormat, 'outline'>): string[][] {
  const withoutBom = text.replace(/^﻿/, '');
  const rows = parseDelimited(withoutBom, format === 'tsv' ? '\t' : csvDelimiterOf(withoutBom))
    .filter((cells) => cells.some((cell) => cell.trim() !== ''));
  const width = Math.max(0, ...rows.map((cells) => cells.length));
  return rows.map((cells) => [...cells, ...Array<string>(width - cells.length).fill('')]);
}

const normalized = (text: string) => text.trim().toLowerCase().replace(/[_\s]+/g, ' ');

/**
 * Where each file column goes at first: the table's column of the same name (or id), the name for a "Name"-like
 * header (else the first column when no column is the name), a new column for the rest. Each table column at most once.
 */
export function guessTargets(headers: readonly string[], columns: readonly ImportColumn[]): ImportTarget[] {
  const taken = new Set<string>();
  const byName = new Map<string, string>();
  for (const column of columns) {
    byName.set(normalized(column.label), column.id);
    if (!byName.has(normalized(column.id))) byName.set(normalized(column.id), column.id);
  }
  const targets = headers.map((header): ImportTarget => {
    const key = normalized(header);
    const columnId = byName.get(key) ?? (NAME_HEADERS.has(key) ? NAME_COLUMN_ID : undefined);
    if (!columnId || taken.has(columnId)) return key ? { kind: 'new' } : { kind: 'skip' };
    taken.add(columnId);
    return { kind: 'column', columnId };
  });
  if (!taken.has(NAME_COLUMN_ID) && targets.length > 0 && targets[0].kind === 'new') targets[0] = { kind: 'column', columnId: NAME_COLUMN_ID };
  return targets;
}

/** Whether every filled cell of a file column is a number (then a new column for it is a number column). */
export function isNumberColumnOf(values: readonly string[]): boolean {
  const filled = values.filter((value) => value.trim() !== '');
  return filled.length > 0 && filled.every((value) => parseTypedNumber(value, '.') !== undefined || parseTypedNumber(value, ',') !== undefined);
}

/**
 * The rows as copied nodes: each file column's cell into its target column, read by `valueOf` as if typed there
 * (undefined: left empty). `targetIds[i]` is the column id of file column i (null: not imported).
 */
export function rowsClipboard(
  rows: readonly string[][], targetIds: readonly (string | null)[], tableId: string,
  valueOf: (columnId: string, text: string, row: number) => unknown,
): NodeClipboard | null {
  const nodes: DataRow[] = rows.map((cells, index) => {
    const node: DataRow = { id: `imported${index}`, parent_child: [] };
    cells.forEach((text, column) => {
      const columnId = targetIds[column];
      if (!columnId || text.trim() === '') return;
      const value = valueOf(columnId, text, index);
      if (value !== undefined && value !== null) node[columnId] = value;
    });
    return node;
  });
  if (nodes.length === 0) return null;
  return { mode: 'copy', tableId, rootIds: nodes.map((node) => String(node['id'])), nodes, when: Date.now() };
}

/** An outline file as copied nodes (null when it has no line with a name). */
export function outlineFileClipboard(text: string, tableId: string): NodeClipboard | null {
  return outlineClipboard(text.replace(/^﻿/, ''), tableId);
}
