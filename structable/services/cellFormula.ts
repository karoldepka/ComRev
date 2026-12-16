/**
 * Formulas typed into a cell, e.g. `=5 + 5` or `=ROUND(19.99 * 1.23, 2)`.
 *
 * The cell keeps the result, so sorting, filters, totals and exports see a plain value; the formula is kept beside it
 * (field `<column>__formula`) and comes back when the cell is edited. It counts only while it still gives the cell's
 * value: a value written over it later (typed, pasted, synced) never shows a formula that is not its own.
 */
import type { DataRow } from '../types/table';
import { hasFormatting } from '../utils/richText';
import { compileFormula, formulaFieldRef } from './formula';

const FORMULA_SUFFIX = '__formula';

/** The field holding the formula of a cell of this column. */
export const cellFormulaField = (columnId: string): string => `${columnId}${FORMULA_SUFFIX}`;

/** The column whose cells' formulas this field holds, if it is such a field. */
export function columnOfFormulaField(fieldId: string): string | undefined {
  return fieldId.endsWith(FORMULA_SUFFIX) ? fieldId.slice(0, -FORMULA_SUFFIX.length) : undefined;
}

/**
 * What was typed, without formatting. Not `plainText`: that reads Markdown, and 2*5*3 would lose its signs.
 */
function typedText(text: string): string {
  if (!hasFormatting(text) || typeof DOMParser === 'undefined') return text;
  return new DOMParser().parseFromString(text, 'text/html').body.textContent ?? '';
}

/** Whether the text typed into a cell is meant as a formula. */
export const isCellFormula = (text: string): boolean => /^\s*=\s*[^\s=]/.test(typedText(text));

/** A decimal comma (5,5) becomes a point, unless a function is called: there a comma separates its values. */
const withDecimalPoints = (text: string): string => (/[A-Za-z]\s*\(/.test(text) ? text : text.replace(/(\d),(\d)/g, '$1.$2'));

export type CellFormulaResult = { ok: true; formula: string; value: number | string | boolean } | { ok: false; error: string };

/** The result of a formula typed into a cell, or why it has none. */
export function evaluateCellFormula(text: string): CellFormulaResult {
  const formula = typedText(text).trim();
  try {
    const compiled = compileFormula(withDecimalPoints(formula));
    if (compiled.fieldIds.length > 0) {
      return { ok: false, error: `${formulaFieldRef(compiled.fieldIds[0])} reads another column: make a calculated column for that` };
    }
    const result = compiled.evaluate({} as DataRow);
    // 0.1 + 0.2 is 0.3, as in a spreadsheet.
    if (typeof result === 'number') return { ok: true, formula, value: Number(result.toPrecision(15)) };
    if (typeof result === 'string' || typeof result === 'boolean') return { ok: true, formula, value: result };
    return { ok: false, error: 'it has no result' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The formula the cell's value comes from, if there is one and it still gives that value. */
export function formulaOfCell(row: DataRow | undefined, columnId: string): string | undefined {
  const formula = row?.[cellFormulaField(columnId)];
  if (typeof formula !== 'string' || !formula) return undefined;
  const result = evaluateCellFormula(formula);
  return result.ok && String(result.value) === String(row?.[columnId]) ? formula : undefined;
}
