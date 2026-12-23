import { columnOfValueNoteField, valueNoteField } from '../services/valueNote';

/** reference: the column holds node ids; its filter keeps rows referring to chosen nodes (`col=id1,id2`). */
export type ColType = 'numeric' | 'text' | 'categorical' | 'boolean' | 'reference';

/** What a filter needs to know of a column. */
export type FilteredColumn = { id: string; filterType?: ColType | null };

/** A table's filters in force, by query param (services/filterAddress.ts, backend_rs/src/types.rs `RowQuery`). */
export type Filters = Record<string, string>;

/** Among the values of a filter: rows where the column has none. The server knows it too (backend_rs/src/types.rs). */
export const EMPTY_VALUE = '__empty__';

export function colType(col: FilteredColumn): ColType | null {
  return col.filterType ?? null;
}

/** The param of the filter on a column's values; null: its values are not filtered. */
export function colFilterParam(col: FilteredColumn): string | null {
  const t = col.filterType;
  // A column's filter acts on that column only (never the whole-table search `q`, which is the search box's).
  if (t === 'text') return `${col.id}_like`;
  if (t === 'numeric') return `${col.id}_min`;
  if (t === 'categorical' || t === 'boolean' || t === 'reference') return col.id;
  return null;
}

/** The param of the filter on the words of the notes kept with a column's values ("yes — the docs say so"). */
export const noteFilterParam = (columnId: string): string => `${valueNoteField(columnId)}_like`;

/** Every filter a column can have: on its values, and on their notes. Both together keep the rows where both hold. */
export const columnFilterParams = (col: FilteredColumn): string[] =>
  [colFilterParam(col), noteFilterParam(col.id)].filter((param) => param !== null);

export const hasColumnFilter = (col: FilteredColumn, filters: Filters): boolean =>
  columnFilterParams(col).some((param) => Boolean(filters[param]));

/**
 * `filters` with one of them set (one there already keeps its place: its chip doesn't jump), or removed (null); the
 * same object when that changes nothing (nothing to load then).
 */
export function withFilter(filters: Filters, param: string, value: string | null): Filters {
  if ((filters[param] ?? '') === (value ?? '')) return filters;
  if (value) return { ...filters, [param]: value };
  const { [param]: _, ...others } = filters;
  return others;
}

export function colFilterPlaceholder(col: FilteredColumn): string {
  const t = col.filterType;
  if (t === 'numeric') return 'Min value…';
  if (t === 'text') return 'Contains…';
  if (t === 'categorical') return 'Exact value (comma = OR)…';
  return 'Value…';
}

// ── Filters by choices ───────────────────────────────────────────────────────

export type FilterChoice = { value: string; label: string };

/** A yes/no column's, as its cells show them: one that nobody answered yet is "not set" (a dash), never a "no". */
export const YES_NO_CHOICES: readonly FilterChoice[] = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
  { value: EMPTY_VALUE, label: 'Not set' },
];

/** The values a filter keeps (comma-separated in its param). */
export const filterValues = (filter: string | undefined): string[] =>
  (filter ?? '').split(',').map((value) => value.trim()).filter(Boolean);

/** A filter with one choice switched on or off; null (no filter) when none is on, or all are: every row is kept. */
export function withChoiceSwitched(filter: string | undefined, choice: string, choices: readonly FilterChoice[]): string | null {
  const on = new Set(filterValues(filter));
  if (!on.delete(choice)) on.add(choice);
  const values = choices.map(({ value }) => value).filter((value) => on.has(value));
  return values.length === 0 || values.length === choices.length ? null : values.join(',');
}

// ── Filters in words ─────────────────────────────────────────────────────────

const inWords = (values: string[], labelOf: (value: string) => string): string => values.map(labelOf).join(' or ');

/** A yes/no filter in words: "yes or not set". */
export const yesNoWords = (filter: string): string =>
  inWords(filterValues(filter), (value) => YES_NO_CHOICES.find((choice) => choice.value === value)?.label.toLowerCase() ?? value);

/** A filter by values in words, `labelOf` naming each (a chosen node's name, not its id). */
export const valuesWords = (filter: string, labelOf: (value: string) => string): string =>
  inWords(filterValues(filter), (value) => (value === EMPTY_VALUE ? 'empty' : labelOf(value)));

/**
 * One filter in words, as its chip says it. `valueLabel`: a filter's values as people read them (names of the chosen
 * nodes, not their ids).
 */
export function filterWords(
  key: string,
  value: string,
  columnLabel: (columnId: string) => string,
  valueLabel: (columnId: string, value: string) => string,
): string {
  if (key === 'q') return `Contains “${value}”`;
  const [, field, test] = /^(.+?)(?:_(min|max|like))?$/.exec(key) ?? ['', key, undefined];
  const notedColumn = columnOfValueNoteField(field);
  const label = notedColumn ? `Note on ${columnLabel(notedColumn)}` : columnLabel(field);
  if (test === 'min') return `${label} ≥ ${value}`;
  if (test === 'max') return `${label} ≤ ${value}`;
  if (test === 'like') return `${label} contains ${inWords(filterValues(value), (part) => `“${part}”`)}`;
  return `${label} = ${valueLabel(field, value)}`;
}
