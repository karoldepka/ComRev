import type { ViewOptions } from '../types/table';

/**
 * A view's summaries (formulas over its rows, see summaryFormula.ts) travel as cells of its row in the `tables`
 * registry, one part per write: `summary__<summary id>` = its formula, `summary_title__<summary id>` = its
 * optional title (null removes either). The backend keeps them in the view's `view_options.summaries` and
 * `view_options.summary_titles`.
 */
export type SummaryPart = 'formula' | 'title';

export type ViewSummary = { id: string; formula: string; title?: string };

const PREFIXES: Record<SummaryPart, string> = { formula: 'summary__', title: 'summary_title__' };
const OPTION_KEYS = { formula: 'summaries', title: 'summary_titles' } as const satisfies Record<SummaryPart, keyof ViewOptions>;

export function viewSummaryField(summaryId: string, part: SummaryPart): string {
  return `${PREFIXES[part]}${summaryId}`;
}

/** The summary and part a `summary__<id>` / `summary_title__<id>` field sets; undefined for any other field. */
export function parseViewSummaryField(field: string): { summaryId: string; part: SummaryPart } | undefined {
  for (const part of Object.keys(PREFIXES) as SummaryPart[]) {
    const prefix = PREFIXES[part];
    if (field.startsWith(prefix) && field.length > prefix.length) return { summaryId: field.slice(prefix.length), part };
  }
  return undefined;
}

/** Options with one part of a summary set, or removed when `value` is null / blank (as the backend stores it). */
export function withViewSummary<T extends ViewOptions>(options: T, summaryId: string, part: SummaryPart, value: string | null): T {
  const key = OPTION_KEYS[part];
  const { [summaryId]: _previous, ...rest } = options[key] ?? {};
  return { ...options, [key]: value?.trim() ? { ...rest, [summaryId]: value } : rest };
}

/** A view's summaries in a steady order (by formula, then id): the same on every device. */
export function viewSummaries(options: ViewOptions | null | undefined): ViewSummary[] {
  const titles = options?.summary_titles ?? {};
  return Object.entries(options?.summaries ?? {})
    .map(([id, formula]) => (titles[id] ? { id, formula, title: titles[id] } : { id, formula }))
    .sort((a, b) => a.formula.localeCompare(b.formula) || a.id.localeCompare(b.id));
}
