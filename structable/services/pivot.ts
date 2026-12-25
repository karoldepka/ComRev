/**
 * Pivot tables: a view's rows grouped by some fields down and others across, with totals in between, e.g. the money
 * of each person by month.
 *
 * Every total (a group's, a line's, the grand one) is calculated from the rows themselves, never from other totals, so
 * averages and medians stay right. The setup is plain data with lists everywhere (several fields down, across, several
 * values), so more can be added without changing what is stored.
 */
import { cleanResult } from '../utils/decimal';
import { asText, SHEET_FUNCTIONS } from './sheetFunctions';

export const PIVOT_AGGREGATES = {
  SUM: 'Sum', COUNTA: 'Count', AVERAGE: 'Average', MIN: 'Lowest', MAX: 'Highest', MEDIAN: 'Median',
} as const;
export type PivotAggregate = keyof typeof PIVOT_AGGREGATES;

/** How dates are put together; other values group as they are. */
export const DATE_GROUPINGS = { day: 'by day', month: 'by month', year: 'by year' } as const;
export type DateGrouping = keyof typeof DATE_GROUPINGS;

export type PivotField = { fieldId: string; by?: DateGrouping };
/** Without a field, the rows themselves are counted. */
export type PivotValue = { fieldId?: string; aggregate: PivotAggregate };
export type PivotOrder = 'name' | 'largest' | 'smallest';
export type PivotSetup = { rows: PivotField[]; columns: PivotField[]; values: PivotValue[]; order: PivotOrder };

export const EMPTY_PIVOT: PivotSetup = { rows: [], columns: [], values: [{ aggregate: 'COUNTA' }], order: 'name' };

const listOf = <T>(value: unknown, isItem: (item: T) => boolean): T[] => (Array.isArray(value) ? (value as T[]).filter(isItem) : []);
const isField = (field: PivotField) => typeof field?.fieldId === 'string';

/** A stored setup; parts this version does not know are left out, undefined when there is none. */
export function parsePivot(text: string | undefined): PivotSetup | undefined {
  if (!text) return undefined;
  try {
    const stored = JSON.parse(text) as Partial<PivotSetup>;
    const values = listOf<PivotValue>(stored.values, (value) => value?.aggregate in PIVOT_AGGREGATES);
    return {
      rows: listOf(stored.rows, isField),
      columns: listOf(stored.columns, isField),
      values: values.length ? values : EMPTY_PIVOT.values,
      order: stored.order ?? 'name',
    };
  } catch {
    return undefined;
  }
}

/** What a pivot reads: a row's value of a field, as a number where it is one. */
export type ReadValue<Row> = (row: Row, fieldId: string) => unknown;

export type PivotGroup = { key: string; labels: string[] };
export type PivotResult = {
  rowGroups: PivotGroup[];
  columnGroups: PivotGroup[];
  /** One total per value of the setup; a missing group (undefined) is the total over all of them. Null: nothing there. */
  totals: (rowKey?: string, columnKey?: string) => (number | null)[];
};

export const NOTHING_LABEL = '(empty)';
const DATE_LENGTH: Record<DateGrouping, number> = { day: 10, month: 7, year: 4 };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

function labelOf(value: unknown, by: DateGrouping | undefined): string {
  const text = asText(value).trim();
  if (!text) return NOTHING_LABEL;
  if (!by || !ISO_DATE.test(text)) return text;
  // A moment counts for the day it was here, not in UTC.
  const moment = text.length > 10 ? new Date(text) : undefined;
  const day = moment && !Number.isNaN(moment.getTime())
    ? `${moment.getFullYear()}-${String(moment.getMonth() + 1).padStart(2, '0')}-${String(moment.getDate()).padStart(2, '0')}` : text;
  return day.slice(0, DATE_LENGTH[by]);
}

function total(value: PivotValue, read: unknown[]): number | null {
  if (read.length === 0) return null;
  if (!value.fieldId) return read.length;
  try {
    const result = (SHEET_FUNCTIONS[value.aggregate] as (...values: unknown[]) => unknown)(read);
    return typeof result === 'number' ? cleanResult(result) : null;
  } catch {
    return null; // e.g. the average of no numbers
  }
}

const byLabels = (a: PivotGroup, b: PivotGroup): number => {
  for (let i = 0; i < a.labels.length; i++) {
    const [left, right] = [a.labels[i], b.labels[i]];
    if (left === right) continue;
    if (left === NOTHING_LABEL || right === NOTHING_LABEL) return left === NOTHING_LABEL ? 1 : -1;
    return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }) || (left < right ? -1 : 1);
  }
  return 0;
};

const ALL = '';

/** Groups `rows` as `setup` says. */
export function computePivot<Row>(rows: readonly Row[], setup: PivotSetup, read: ReadValue<Row>): PivotResult {
  const rowGroups = new Map<string, PivotGroup>();
  const columnGroups = new Map<string, PivotGroup>();
  /** Row group → column group → per value, what its rows hold; ALL holds the totals' rows. */
  const cells = new Map<string, Map<string, unknown[][]>>();

  const groupOf = (row: Row, fields: PivotField[], groups: Map<string, PivotGroup>): string => {
    if (fields.length === 0) return ALL;
    const labels = fields.map((field) => labelOf(read(row, field.fieldId), field.by));
    const key = JSON.stringify(labels);
    if (!groups.has(key)) groups.set(key, { key, labels });
    return key;
  };
  const collect = (rowKey: string, columnKey: string, values: unknown[]) => {
    let line = cells.get(rowKey);
    if (!line) cells.set(rowKey, line = new Map());
    let cell = line.get(columnKey);
    if (!cell) line.set(columnKey, cell = values.map(() => []));
    cell.forEach((list, index) => list.push(values[index]));
  };
  for (const row of rows) {
    const rowKey = groupOf(row, setup.rows, rowGroups);
    const columnKey = groupOf(row, setup.columns, columnGroups);
    const values = setup.values.map((value) => (value.fieldId ? read(row, value.fieldId) : row));
    for (const inRow of new Set([rowKey, ALL])) for (const inColumn of new Set([columnKey, ALL])) collect(inRow, inColumn, values);
  }

  const totals: PivotResult['totals'] = (rowKey = ALL, columnKey = ALL) => {
    const cell = cells.get(rowKey)?.get(columnKey);
    return setup.values.map((value, index) => total(value, cell?.[index] ?? []));
  };
  const size = new Map([...rowGroups.keys()].map((key) => [key, totals(key)[0]]));
  const byName = [...rowGroups.values()].sort(byLabels);
  const direction = setup.order === 'largest' ? -1 : 1;
  const sorted = setup.order === 'name' ? byName : byName.sort((a, b) => {
    const [left, right] = [size.get(a.key) ?? null, size.get(b.key) ?? null];
    // Groups without a number come last either way.
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return (left - right) * direction;
  });
  return { rowGroups: sorted, columnGroups: [...columnGroups.values()].sort(byLabels), totals };
}
