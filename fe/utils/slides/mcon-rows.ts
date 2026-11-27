import type { CategoryInclusionHardcoded, MantraEntry } from '@/utils/mcon.config';

// The mcon mantras live in a Structable table, one row per mantra: add, edit
// and delete them in the Structable UI at /t/mcon. This file converts between
// those rows and MantraEntry. It is shared with scripts/mcon-structable.mjs,
// which Node runs via type stripping, so it must keep to type-only imports.

export const MCON_TABLE_ID = 'mcon';

/** Mantra fields, stored as Structable text columns in this display order (right after full_name, the mantra itself). */
export const MCON_COLUMNS = [
  { id: 'examples', title: 'Examples', description: 'Short caption shown under the mantra.' },
  { id: 'author', title: 'Author', description: 'Shown as attribution under the mantra.' },
  { id: 'sentiment', title: 'Sentiment', description: 'e.g. loving, growth, hardcore, dreaming, calm, focus' },
  { id: 'emotion', title: 'Emotion', description: '' },
  { id: 'style', title: 'Style', description: '' },
  {
    id: 'categories',
    title: 'Categories',
    description: 'Comma-separated, optionally with an intensity, e.g. "motivation, efficiency 50%". Used by ?categories= filtering.',
  },
] as const;

export type MconColumnId = (typeof MCON_COLUMNS)[number]['id'];

/** The part of a Structable row the mantra slideshow uses. */
export type MconRow = { id: string; full_name: string } & Partial<Record<MconColumnId, string>>;

/**
 * Slideshow order = Structable's manual row order (Move up/down sets `position`).
 * backend_rs puts rows without a position last, oldest first, so new rows are appended.
 */
export const MCON_ROW_SORT = 'position:asc';

const CATEGORY_WITH_INTENSITY = /^(.+?)\s+(\d+(?:\.\d+)?)%$/;

function nonBlankText(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value);
  return text.trim() ? text : undefined;
}

/** "motivation, efficiency 50%" → { motivation: {}, efficiency: { intensityPercent: 50 } } */
export function parseCategories(value: unknown): MantraEntry['categories'] {
  const tokens = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(',') : [];
  const categories: Record<string, CategoryInclusionHardcoded> = {};
  for (const token of tokens) {
    const category = token.trim().toLowerCase();
    if (!category) continue;
    const match = CATEGORY_WITH_INTENSITY.exec(category);
    if (match) categories[match[1]] = { intensityPercent: Number(match[2]) };
    else categories[category] = {};
  }
  return Object.keys(categories).length > 0 ? categories : undefined;
}

export function formatCategories(categories: MantraEntry['categories']): string {
  return Object.entries(categories ?? {})
    .map(([category, inclusion]) =>
      inclusion?.intensityPercent === undefined ? category : `${category} ${inclusion.intensityPercent}%`,
    )
    .join(', ');
}

/** Keeps only the mantra fields of a Structable row; null when it has no id or no mantra text. */
export function toMconRow(row: Record<string, unknown>): MconRow | null {
  const id = nonBlankText(row.id);
  const fullName = nonBlankText(row.full_name);
  if (id === undefined || fullName === undefined) return null;
  const mconRow: MconRow = { id, full_name: fullName };
  for (const { id: columnId } of MCON_COLUMNS) {
    const value =
      columnId === 'categories' ? formatCategories(parseCategories(row.categories)) : nonBlankText(row[columnId]);
    if (value) mconRow[columnId] = value;
  }
  return mconRow;
}

function mantraFromRow(row: MconRow): MantraEntry {
  const entry: MantraEntry = {
    examples: row.examples,
    author: row.author,
    sentiment: row.sentiment,
    emotion: row.emotion,
    style: row.style,
    categories: parseCategories(row.categories),
  };
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
}

/** Rows in slideshow order → the title-keyed map makeSlides expects. The mantra text is also its translation key, so a duplicate keeps its first row. */
export function mantrasFromRows(rows: readonly Record<string, unknown>[]): Record<string, MantraEntry> {
  const mantras = new Map<string, MantraEntry>();
  for (const row of rows) {
    const mconRow = toMconRow(row);
    if (!mconRow) continue;
    if (mantras.has(mconRow.full_name)) {
      console.warn(`Duplicate mantra in Structable table ${MCON_TABLE_ID} (row ${mconRow.id}) skipped:`, mconRow.full_name);
      continue;
    }
    mantras.set(mconRow.full_name, mantraFromRow(mconRow));
  }
  return Object.fromEntries(mantras);
}
