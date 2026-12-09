/** Pixels per unit; `em` / `rem` / `ch` follow the page's root font size. */
function pixelsPer(unit: string, rootFontPx: number): number | undefined {
  switch (unit) {
    case '':
    case 'px': return 1;
    case 'em':
    case 'rem': return rootFontPx;
    case 'ch': return rootFontPx / 2;
    case 'pt': return 96 / 72;
    case 'pc': return 16;
    case 'in': return 96;
    case 'cm': return 96 / 2.54;
    case 'mm': return 96 / 25.4;
    default: return undefined;
  }
}

/** The page's root font size in px (16 when there is no page, e.g. on the server). */
export function rootFontPx(): number {
  if (typeof document === 'undefined') return 16;
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : 16;
}

/**
 * A length typed with or without a unit, in px: "300", "300px", "300 px", "100em", "12.5 rem", "2in".
 * Undefined for anything else (an unknown unit, a negative or empty value).
 */
export function parseCssLength(value: unknown, rootFont = rootFontPx()): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
  const match = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-z]*)\s*$/i.exec(String(value ?? ''));
  if (!match) return undefined;
  const amount = Number(match[1].replace(',', '.'));
  const perUnit = pixelsPer(match[2].toLowerCase(), rootFont);
  return perUnit === undefined ? undefined : amount * perUnit;
}

/** "206 px" for a width in px (rounded). */
export function formatPx(px: number): string {
  return `${Math.round(px)} px`;
}
