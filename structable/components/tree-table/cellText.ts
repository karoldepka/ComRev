import { CLASSES_COL_ID, EFFECTIVE_CLASSES_COL_ID, FULL_NAME_COL_ID, isBooleanColumn, isFileColumn, isNumberColumn, isRatingColumn, isReferenceColumn, isTimestampColumn, isTriStateColumn, parseNumberInput, PARENT_CHILD_FIELD_ID, type Column } from './columns';
import { PRIVATE_ITEM } from '../../services/access';
import { isTriangularTypes, parseTriangular, triangularEditText } from './triangular';
import { parseTimestampInput, timestampEditText } from '../../utils/formatting';
import { searchText } from './search';
import { evaluateCellFormula, isCellFormula } from '../../services/cellFormula';

/** The attribute holds links to nodes (a reference, the classes, the children): its strings are node ids, not words. */
const holdsLinks = (column: Column | undefined): boolean => !!column
  && (isReferenceColumn(column) || column.id === CLASSES_COL_ID || column.id === EFFECTIVE_CLASSES_COL_ID
    || column.id === PARENT_CHILD_FIELD_ID);

/**
 * A value as text for the clipboard (what a spreadsheet gets): yes/no as TRUE/FALSE, node lists as their names.
 * A linked node `nameOf` cannot name — one this reader may not read, or has not loaded — is "Private item" when
 * the attribute is known to hold links, never its id, which may itself be a name someone chose (docs/auth.md).
 * Without the attribute, a string list is words and stays as it is.
 */
export function cellCopyText(value: unknown, nameOf: (id: string) => string | undefined, column?: Column): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (holdsLinks(column) && typeof value === 'string') return value === '' ? '' : nameOf(value) ?? PRIVATE_ITEM;
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string'
      ? nameOf(item) ?? (holdsLinks(column) ? PRIVATE_ITEM : item)
      : searchText(item))).filter(Boolean).join(', ');
  }
  return searchText(value).replace(/\s+/g, (space) => (space.includes('\n') ? '\n' : ' ')).trim();
}

const YES = /^(true|yes|y|1|x|✓|✔)$/i;
const NO = /^(false|no|n|0|)$/i;

export type ParsedCell = { ok: true; value: unknown } | { ok: false; reason: string };

/** A cell's value as the text its editor starts with. */
export function cellEditText(column: Column, value: unknown): string {
  if (isTriangularTypes(column.types)) return triangularEditText(value);
  if (isTimestampColumn(column)) return timestampEditText(value) ?? (value == null ? '' : String(value));
  return value == null ? '' : String(value);
}

/** The column's cells hold free text (which may be formatted and hold pictures), not a number, a date, links… */
const holdsText = (column: Column): boolean => !(column.id === PARENT_CHILD_FIELD_ID || column.id === CLASSES_COL_ID
  || isReferenceColumn(column) || isFileColumn(column) || Boolean(column.matrix) || isNumberColumn(column) || isRatingColumn(column)
  || isBooleanColumn(column) || isTimestampColumn(column) || isTriangularTypes(column.types));

/** How an image pasted into a cell of `column` is kept: as a file (file column), embedded in its text, or not at all. */
export function imagePasteKind(column: Column): 'file' | 'text' | null {
  if (isFileColumn(column)) return 'file';
  return holdsText(column) ? 'text' : null;
}

/** A cell's value with the formula it was calculated from. */
export type CalculatedCell = { ok: true; value: unknown; formula: string } | { ok: false; reason: string };

/**
 * A formula typed into a cell of a number or text column (`=5 + 5`), calculated; null when the text is none. In a text
 * column, text that merely starts with = and is no formula stays text; names are always text.
 */
export function parseCellFormula(column: Column, text: string): CalculatedCell | null {
  const isNumber = isNumberColumn(column);
  if (column.id === FULL_NAME_COL_ID || column.matrix || !(isNumber || holdsText(column)) || !isCellFormula(text)) return null;
  const result = evaluateCellFormula(text);
  if (!isNumber) return result.ok ? { ok: true, value: String(result.value), formula: result.formula } : null;
  if (!result.ok) return { ok: false, reason: result.error };
  return typeof result.value === 'number' ? { ok: true, value: result.value, formula: result.formula } : { ok: false, reason: 'the result is not a number' };
}

/** Text pasted into a cell of `column`, as the value to store (as if typed into its editor). */
export function parseCellText(column: Column, text: string): ParsedCell {
  if (column.id === PARENT_CHILD_FIELD_ID || column.id === CLASSES_COL_ID || isReferenceColumn(column) || isFileColumn(column)) {
    return { ok: false, reason: `${column.label} holds links or files, not text` };
  }
  if (isBooleanColumn(column)) {
    const trimmed = text.trim();
    // Three-state cells keep "not set" (blank) apart from "no".
    if (trimmed === '' && (isTriStateColumn(column) || column.matrix)) return { ok: true, value: null };
    if (YES.test(trimmed)) return { ok: true, value: true };
    if (NO.test(trimmed)) return { ok: true, value: false };
    return { ok: false, reason: `"${trimmed}" is not yes or no` };
  }
  if (isTriangularTypes(column.types)) {
    const parsed = parseTriangular(text);
    return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, reason: parsed.error };
  }
  if (isTimestampColumn(column)) {
    const parsed = parseTimestampInput(text);
    return parsed === undefined ? { ok: false, reason: `"${text.trim()}" is not a date` } : { ok: true, value: parsed };
  }
  if (isNumberColumn(column) || isRatingColumn(column)) {
    const calculated = parseCellFormula(column, text);
    if (calculated?.ok) return { ok: true, value: calculated.value };
    const parsed = parseNumberInput(text);
    return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, reason: parsed.reason };
  }
  return { ok: true, value: text };
}

/**
 * A value copied from another cell, as the value for a cell of `column`: as it is into the same column, and text
 * into text (formatting, pictures and links kept); into a column of another kind, read from its text as if typed.
 */
export function copiedCellValue(column: Column, copied: { value: unknown; sameColumn: boolean; text: string }): ParsedCell {
  const keepsValue = copied.sameColumn ? parseCellText(column, '').ok : typeof copied.value === 'string' && holdsText(column);
  return keepsValue ? { ok: true, value: copied.value } : parseCellText(column, copied.text);
}
