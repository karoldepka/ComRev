import type { ViewOptions } from '../types/table';

/**
 * A view's summaries (formulas over its rows, see summaryFormula.ts) travel as cells of its row in the `tables`
 * registry, one per write: `summary__<summary id>` = its formula (null removes it). The backend keeps them in the
 * view's `view_options.summaries`.
 */
const PREFIX = 'summary__';

export function viewSummaryField(summaryId: string): string {
  return `${PREFIX}${summaryId}`;
}

/** The summary id of a `summary__<id>` field; undefined for any other field. */
export function parseViewSummaryField(field: string): string | undefined {
  return field.startsWith(PREFIX) && field.length > PREFIX.length ? field.slice(PREFIX.length) : undefined;
}

/** Options with one summary set, or removed when `formula` is null / blank (as the backend stores it). */
export function withViewSummary<T extends ViewOptions>(options: T, summaryId: string, formula: string | null): T {
  const { [summaryId]: _previous, ...rest } = options.summaries ?? {};
  return { ...options, summaries: formula?.trim() ? { ...rest, [summaryId]: formula } : rest };
}

/** A view's summaries in a steady order (by formula, then id): the same on every device. */
export function viewSummaries(options: ViewOptions | null | undefined): { id: string; formula: string }[] {
  return Object.entries(options?.summaries ?? {})
    .map(([id, formula]) => ({ id, formula }))
    .sort((a, b) => a.formula.localeCompare(b.formula) || a.id.localeCompare(b.id));
}
