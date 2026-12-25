/**
 * Settings a view keeps per column, each as one cell of the view's row in the `tables` registry:
 * `<prefix><column id>` = the setting as text (null removes it), kept in the view's `view_options.<key>` by column id.
 * The backend maps the same prefixes (VIEW_RULE_PREFIXES in backend_rs/src/store/pg.rs).
 */
import type { ViewOptions } from '../types/table';

export const COLUMN_OPTION_PREFIXES = {
  /** Colors of the column's cells by their values (services/viewColors.ts). */
  column_colors: 'column_color__',
  /** How the column's numbers are shown (services/viewFormats.ts). */
  column_formats: 'column_format__',
} as const;
/** Whether a column stays in sight at the left (the backend's COLUMN_FROZEN). */
const FROZEN_PREFIX = 'column_frozen__';
export type ColumnOptionKey = keyof typeof COLUMN_OPTION_PREFIXES;

const KEYS = Object.keys(COLUMN_OPTION_PREFIXES) as ColumnOptionKey[];

/** The registry cell holding a column's setting. */
export const columnOptionField = (key: ColumnOptionKey, columnId: string): string => `${COLUMN_OPTION_PREFIXES[key]}${columnId}`;

/** Which setting of which column a registry cell holds; undefined for any other cell. */
export function parseColumnOptionField(field: string): { key: ColumnOptionKey; columnId: string } | undefined {
  for (const key of KEYS) {
    const prefix = COLUMN_OPTION_PREFIXES[key];
    if (field.startsWith(prefix) && field.length > prefix.length) return { key, columnId: field.slice(prefix.length) };
  }
  return undefined;
}

/** Options with a column's setting set, or removed when `text` is null / blank (as the backend stores it). */
export function withColumnOption<T extends ViewOptions>(options: T, key: ColumnOptionKey, columnId: string, text: string | null): T {
  const { [columnId]: _previous, ...rest } = options[key] ?? {};
  return { ...options, [key]: text?.trim() ? { ...rest, [columnId]: text } : rest };
}

/** A setting's stored JSON, read by `read` per column (columns whose setting reads as undefined are left out). */
export function columnOptionsOf<T>(
  options: ViewOptions | null | undefined, key: ColumnOptionKey, read: (text: string, columnId: string) => T | undefined,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const [columnId, text] of Object.entries(options?.[key] ?? {})) {
    const value = read(text, columnId);
    if (value !== undefined) result.set(columnId, value);
  }
  return result;
}

/** The registry cell that says whether a view keeps a column at its left. */
export const frozenField = (columnId: string): string => `${FROZEN_PREFIX}${columnId}`;

/** Which column a registry cell keeps at the left of a view; undefined for any other cell. */
export function parseFrozenField(field: string): string | undefined {
  return field.startsWith(FROZEN_PREFIX) ? field.slice(FROZEN_PREFIX.length) || undefined : undefined;
}

/** What a setting change is, in the sync panel's words ("the colors of", "the number format of"). */
export const COLUMN_OPTION_WORDS: Record<ColumnOptionKey, string> = {
  column_colors: 'the colors',
  column_formats: 'the number format',
};
