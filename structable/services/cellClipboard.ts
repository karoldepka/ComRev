import { carriedInHtml, escapeHtml, writeHtmlAndText } from './appClipboard';
import { hasFormatting, sanitizeFormatting } from '../utils/richText';
import { toTsv } from './tsv';

/**
 * Copied cell values on the system clipboard: as tab-separated text (what spreadsheets and text fields read), and as
 * HTML that carries the values as they are, so a cell pasted in this app keeps its formatting, pictures and page
 * links, and one pasted in a document or a spreadsheet keeps its formatting.
 */
export type CopiedCells = {
  /** The table the values were copied from (its column ids mean nothing in another one). */
  tableId: string;
  columnIds: string[];
  /** Row by row, a value per column. */
  values: unknown[][];
};

const HTML_ATTRIBUTE = 'data-structable-cells';

const isCopiedCells = (value: unknown): value is CopiedCells => {
  const candidate = value as Partial<CopiedCells> | null;
  return typeof candidate?.tableId === 'string' && Array.isArray(candidate.columnIds)
    && Array.isArray(candidate.values) && candidate.values.every(Array.isArray);
};

/** One value for other apps: its formatting, unless it holds pictures or links (written as links only this app reads). */
const cellHtml = (value: unknown, text: string): string =>
  typeof value === 'string' && hasFormatting(value) && !value.includes('](')
    ? sanitizeFormatting(value)
    : escapeHtml(text).replace(/\n/g, '<br>');

/** `texts`: the same cells as plain text. One cell is a piece of text, not a table of one cell. */
export function copiedCellsHtml(cells: CopiedCells, texts: string[][]): string {
  const carried = `${HTML_ATTRIBUTE}="${escapeHtml(JSON.stringify(cells))}"`;
  const htmlAt = (row: number, column: number) => cellHtml(cells.values[row][column], texts[row][column]);
  if (texts.length === 1 && texts[0].length === 1) return `<span ${carried}>${htmlAt(0, 0)}</span>`;
  const rows = texts.map((row, rowIndex) => `<tr>${row.map((_, columnIndex) => `<td>${htmlAt(rowIndex, columnIndex)}</td>`).join('')}</tr>`);
  return `<table ${carried}><tbody>${rows.join('')}</tbody></table>`;
}

/** The cells inside pasted HTML, or null when it has none. */
export const copiedCellsFromHtml = (html: string): CopiedCells | null => carriedInHtml(html, HTML_ATTRIBUTE, isCopiedCells);

/** Rejects when the clipboard could not be written (then nothing was copied). */
export const copyCells = (cells: CopiedCells, texts: string[][]): Promise<void> =>
  writeHtmlAndText(Promise.resolve({ html: copiedCellsHtml(cells, texts), text: toTsv(texts) }));
