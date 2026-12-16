import { useMemo } from 'react';
import type { DataRow } from '../../types/table';
import { compileSummary } from '../../services/summaryFormula';
import logger from '../../utils/logger';
import type { Column } from './columns';
import { cellRuleValue, type ComputedValues } from './useCellRules';
import type { SummaryResult } from './SummaryBar';

/** A summary slower than this to compute is logged (it is recomputed on every change of the rows). */
const SLOW_SUMMARY_MS = 30;

/**
 * Summaries over the view's rows (all loaded nodes that are not hidden, collapsed ones included): each formula's
 * result, computed once per change of the rows. A row's field reads as its cell shows it (calculated columns
 * computed, names as plain text).
 */
export function useSummaryResults(rows: DataRow[], hiddenRowIds: ReadonlySet<string>, columns: Column[], computed: ComputedValues) {
  return useMemo(() => {
    const shownRows = rows.filter((row) => !hiddenRowIds.has(String(row['id'] ?? '')));
    const columnById = new Map(columns.map((col) => [col.id, col]));
    const cache = new Map<string, SummaryResult>();
    const compute = (formula: string): SummaryResult => {
      const started = performance.now();
      try {
        const summary = compileSummary(formula);
        const valueRows = shownRows.map((row) => Object.fromEntries([
          ['id', row['id']],
          ...summary.fieldIds.map((fieldId) => {
            const col = columnById.get(fieldId);
            return [fieldId, col ? cellRuleValue(row, col, computed) : row[fieldId]];
          }),
        ]));
        return { value: summary.evaluate(valueRows) };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      } finally {
        const elapsed = performance.now() - started;
        if (elapsed > SLOW_SUMMARY_MS) logger.warn({ formula, rows: shownRows.length, ms: Math.round(elapsed) }, 'summary slow to compute');
      }
    };
    const resultOf = (formula: string): SummaryResult => {
      let result = cache.get(formula);
      if (!result) cache.set(formula, result = compute(formula));
      return result;
    };
    return { resultOf, shownRows, rowCount: shownRows.length };
  }, [rows, hiddenRowIds, columns, computed]);
}
