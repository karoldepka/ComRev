/**
 * Cell values as tab-separated text, the way spreadsheets (Google Sheets, Excel, LibreOffice) put a range on the
 * clipboard: a tab between cells, a line break between rows, and a value holding a tab, a line break or a quote
 * in quotes (a quote inside doubled).
 */

const NEEDS_QUOTES = /[\t\n\r"]/;

export function toTsv(rows: string[][]): string {
  return rows.map((cells) => cells.map((cell) => (NEEDS_QUOTES.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join('\t')).join('\n');
}

/** The rows of cells in tab-separated text (a trailing line break adds no empty row). */
export function parseTsv(text: string): string[][] {
  return parseDelimited(text, '\t');
}

/** The rows of cells in text with `delimiter` between cells (CSV: ','; quoting as in TSV). */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let at = 0;
  const endCell = () => { cells.push(cell); cell = ''; };
  const endRow = () => { endCell(); rows.push(cells); cells = []; };
  while (at < text.length) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') { cell += '"'; at += 2; continue; }
      if (char === '"') { quoted = false; at += 1; continue; }
      cell += char;
      at += 1;
      continue;
    }
    if (char === '"' && cell === '') { quoted = true; at += 1; continue; }
    if (char === delimiter) { endCell(); at += 1; continue; }
    if (char === '\r' && text[at + 1] === '\n') { endRow(); at += 2; continue; }
    if (char === '\n' || char === '\r') { endRow(); at += 1; continue; }
    cell += char;
    at += 1;
  }
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}
