import { CLASSES_COL_ID, isFileColumn, isNumberColumn, isRatingColumn, isReferenceColumn, parseNumberInput, PARENT_CHILD_FIELD_ID, type Column } from './columns';
import { isTriangularTypes, parseTriangular } from './triangular';
import { searchText } from './search';

/** A value as text for the clipboard (what a spreadsheet gets): yes/no as TRUE/FALSE, node lists as their names. */
export function cellCopyText(value: unknown, nameOf: (id: string) => string | undefined): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? nameOf(item) ?? item : searchText(item))).filter(Boolean).join(', ');
  }
  return searchText(value).replace(/\s+/g, (space) => (space.includes('\n') ? '\n' : ' ')).trim();
}

const YES = /^(true|yes|y|1|x|✓|✔)$/i;
const NO = /^(false|no|n|0|)$/i;

export type ParsedCell = { ok: true; value: unknown } | { ok: false; reason: string };

/** How an image pasted into a cell of `column` is kept: as a file (file column), embedded in its text, or not at all. */
export function imagePasteKind(column: Column): 'file' | 'text' | null {
  if (isFileColumn(column)) return 'file';
  const holdsOtherThings = column.id === PARENT_CHILD_FIELD_ID || column.id === CLASSES_COL_ID || isReferenceColumn(column)
    || Boolean(column.matrix) || isNumberColumn(column) || isRatingColumn(column) || isTriangularTypes(column.types);
  return holdsOtherThings ? null : 'text';
}

/** Text pasted into a cell of `column`, as the value to store (as if typed into its editor). */
export function parseCellText(column: Column, text: string): ParsedCell {
  if (column.id === PARENT_CHILD_FIELD_ID || column.id === CLASSES_COL_ID || isReferenceColumn(column) || isFileColumn(column)) {
    return { ok: false, reason: `${column.label} holds links or files, not text` };
  }
  if (column.matrix?.valueType === 'boolean') {
    const trimmed = text.trim();
    if (YES.test(trimmed)) return { ok: true, value: true };
    if (NO.test(trimmed)) return { ok: true, value: false };
    return { ok: false, reason: `"${trimmed}" is not yes or no` };
  }
  if (isTriangularTypes(column.types)) {
    const parsed = parseTriangular(text);
    return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, reason: parsed.error };
  }
  if (isNumberColumn(column) || isRatingColumn(column)) {
    const parsed = parseNumberInput(text);
    return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, reason: `"${text.trim()}" is not a number` };
  }
  return { ok: true, value: text };
}
