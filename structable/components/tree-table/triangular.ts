import { average } from '../../utils/decimal';

/**
 * Triangular distribution (three-point estimate): min, mode (most likely), max. A cell stores
 * `{min, max}` plus `mode` only when given; without it the mode is half-way between min and max,
 * so it stays centred if min or max change later.
 */
export const TRIANGULAR_TYPE = 'triangular';

export type Triangular = { min: number; mode?: number; max: number };

export function isTriangularTypes(types: string[] | undefined | null): boolean {
  return !!types?.includes(TRIANGULAR_TYPE);
}

export function asTriangular(value: unknown): Triangular | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { min, mode, max } = value as Record<string, unknown>;
  if (typeof min !== 'number' || typeof max !== 'number') return null;
  return typeof mode === 'number' ? { min, mode, max } : { min, max };
}

export const modeOf = (t: Triangular): number => t.mode ?? average([t.min, t.max]);
export const meanOf = (t: Triangular): number => average([t.min, modeOf(t), t.max]);

/**
 * Typed text → value. "5" (certain: min = max), "2 10" (mode half-way), "2 5 10", also with "-", "–", "..", ";" or "/" between;
 * decimal commas are accepted when numbers are separated by spaces. Blank clears the cell.
 */
export function parseTriangular(text: string): { ok: true; value: Triangular | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  // Separators: whitespace, en/em dash, "..", ";", "/", or a hyphen between two numbers.
  const parts = trimmed
    .replace(/(\d)\s*-\s*(?=\d)/g, '$1 ')
    .split(/\s+|[–—;/]|\.\.+/)
    .filter(Boolean)
    .map((part) => Number(part.replace(',', '.')));
  if (parts.length > 3 || parts.some((n) => !Number.isFinite(n))) {
    return { ok: false, error: 'Type one number, min and max, or min, most likely and max, e.g. "5", "2 10" or "2 5 10"' };
  }
  const [min, mode, max] = parts.length === 1 ? [parts[0], undefined, parts[0]]
    : parts.length === 2 ? [parts[0], undefined, parts[1]] : parts;
  if (min > max || (mode !== undefined && (mode < min || mode > max))) {
    return { ok: false, error: 'Needs min ≤ most likely ≤ max' };
  }
  return { ok: true, value: mode === undefined ? { min, max } : { min, mode, max } };
}

const number = (n: number) => String(Math.round(n * 1000) / 1000);

/** Editor text: "5" (certain), "2 10" or "2 5 10". */
export function triangularEditText(value: unknown): string {
  const t = asTriangular(value);
  if (!t) return '';
  if (t.min === t.max) return number(t.min);
  return t.mode === undefined ? `${number(t.min)} ${number(t.max)}` : `${number(t.min)} ${number(t.mode)} ${number(t.max)}`;
}

/** Cell text: "2 – 6 – 10", or "5" when certain. */
export function triangularLabel(t: Triangular): string {
  if (t.min === t.max) return number(t.min);
  return `${number(t.min)} – ${number(modeOf(t))} – ${number(t.max)}`;
}
