import { readFileSync } from 'node:fs';
import { colord, extend } from 'colord';
import a11yPlugin from 'colord/plugins/a11y';
import { describe, expect, it } from 'vitest';
import { THEME_CSS_FILE, withDefaultColors } from '../scripts/themeCss';
import { contrastOf, themeVars, type ThemeColors, type ThemeVars } from './themeColors';
import { BUILT_IN_THEMES } from './themes';
import { CELL_COLORS } from './viewColors';

extend([a11yPlugin]);

const css = readFileSync(THEME_CSS_FILE, 'utf8').replace(/\r\n/g, '\n');
const valueIn = (vars: ThemeVars) => (name: string) => vars[name as keyof ThemeVars];

/** [text, background, least contrast]: body text 4.5, large text and parts of controls 3 (WCAG AA). */
const READABLE: [string, string, number][] = [
  ['--app-fg', '--surface', 4.5], ['--app-fg', '--app-bg', 4.5], ['--app-fg', '--surface-header', 4.5],
  ['--app-fg', '--selection-bg', 4.5], ['--app-fg', '--header-selection-bg', 4.5],
  ...CELL_COLORS.map((color): [string, string, number] => ['--app-fg', `--cell-${color}`, 4.5]),
  ['--text-muted', '--surface', 4.5], ['--text-muted', '--surface-header', 4.5],
  ['--text-subtle', '--surface', 4.5], ['--text-subtle', '--surface-header', 4.5], ['--text-subtle', '--surface-soft', 4.5],
  ['--color-primary-text', '--surface', 4.5], ['--color-secondary-text', '--surface', 4.5],
  ['--color-primary-text', '--surface-soft', 4.5], ['--color-secondary-text', '--surface-soft', 4.5],
  ...['positive', 'warning', 'negative'].flatMap((style): [string, string, number][] =>
    ['--surface', `--text-${style}-bg`].map((background) => [`--text-${style}`, background, 4.5])),
  ...['from', 'via', 'to'].flatMap((stop): [string, string, number][] =>
    ['--surface', '--selection-bg'].map((background) => [`--text-fancy-${stop}`, background, 4.5])),
  ['--color-primary', '--surface', 3], ['--color-secondary', '--surface', 3], ['--danger', '--surface', 4.5],
  ...['--color-primary', '--color-primary-hover', '--color-secondary', '--danger', '--danger-hover', '--success', '--warning']
    .map((name): [string, string, number] => [`${name}-contrast`, name, 3]),
];

function unreadable(vars: ThemeVars): string[] {
  const value = valueIn(vars);
  return READABLE.flatMap(([text, background, least]) => {
    const contrast = colord(value(text)).contrast(value(background));
    return contrast >= least ? [] : [`${text} on ${background}: contrast ${contrast}, needs ${least}`];
  });
}

/** `at` (0–1) of the way between two colours. */
function between(from: string, to: string, at: number): string {
  const [start, end] = [colord(from).toRgb(), colord(to).toRgb()];
  const channel = (name: 'r' | 'g' | 'b') => start[name] + (end[name] - start[name]) * at;
  return colord({ r: channel('r'), g: channel('g'), b: channel('b') }).toHex();
}

/** What the browser shows `color` as under `filter: hue-rotate(degrees)` (the matrix of the Filter Effects standard). */
function hueRotated(color: string, degrees: number): string {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const { r, g, b } = colord(color).toRgb();
  const [red, green, blue] = [
    [0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928],
    [0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283],
    [0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072],
  ].map((row) => Math.min(255, Math.max(0, row[0] * r + row[1] * g + row[2] * b)));
  return colord({ r: red, g: green, b: blue }).toHex();
}

/** How far the CSS swings the colours of each text style. */
const TURNS = Object.fromEntries([...css.matchAll(/\.text-(\w+)[^{}]*\{[^}]*--style-turn: (\d+)deg/g)].map(([, style, degrees]) => [style, Number(degrees)]));
const MOMENTS = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1];
/** Between the stops of the fancy gradient, and for a moment of the swing, a little less will do. */
const PASSING_CONTRAST = 3.9;

/** The least contrast of a text style while its colours swing. */
function swingContrast(style: string, vars: ThemeVars): number {
  const value = valueIn(vars);
  const moments = MOMENTS.map((moment) => moment * TURNS[style]);
  if (style !== 'fancy') {
    // The words and the tint behind them swing together.
    return Math.min(...moments.map((degrees) =>
      colord(hueRotated(value(`--text-${style}`), degrees)).contrast(hueRotated(value(`--text-${style}-bg`), degrees))));
  }
  const stops = ['from', 'via', 'to'].map((stop) => value(`--text-fancy-${stop}`));
  const shades = [0, 0.25, 0.5, 0.75, 1].flatMap((at) => [between(stops[0], stops[1], at), between(stops[1], stops[2], at)]);
  return Math.min(...shades.flatMap((shade) => moments.flatMap((degrees) =>
    ['--surface', '--selection-bg'].map((behind) => colord(hueRotated(shade, degrees)).contrast(value(behind))))));
}

/** Colours a person may pick, the same ones on every run: a light or a dark background, any text and primary colour. */
function pickedColors(count: number): ThemeColors[] {
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const color = (lightness = random() * 100) => colord({ h: random() * 360, s: random() * 100, l: lightness }).toHex();
  return Array.from({ length: count }, (_, index) => ({ background: color((index % 2) * 75 + random() * 25), text: color(), primary: color() }));
}

describe('the built-in themes', () => {
  it('are 30, each with its own id', () => {
    expect(new Set(BUILT_IN_THEMES.map((theme) => theme.id)).size).toBe(30);
    expect(BUILT_IN_THEMES).toHaveLength(30);
  });

  it.each(BUILT_IN_THEMES.map((theme) => [theme.name, themeVars(theme.colors)] as const))('%s is readable', (_, vars) => {
    expect(unreadable(vars)).toEqual([]);
  });

  it('are in globals.css as they are now, for the moment before the app runs (else: npx tsx scripts/write-theme-css.ts)', () => {
    expect(css === withDefaultColors(css)).toBe(true);
  });
});

describe('styled text while its colours swing', () => {
  it('has a swing for every style', () => {
    expect(Object.keys(TURNS).sort()).toEqual(['fancy', 'negative', 'positive', 'warning']);
  });

  it.each(['positive', 'warning', 'negative', 'fancy'])('%s stays readable in every built-in theme', (style) => {
    const least = style === 'fancy' ? PASSING_CONTRAST : 4.5;
    const contrasts = BUILT_IN_THEMES.map((theme) => ({ theme: theme.id, contrast: swingContrast(style, themeVars(theme.colors)) }));
    expect(contrasts.filter(({ contrast }) => contrast < least)).toEqual([]);
  });

  it.each(['positive', 'warning', 'negative', 'fancy'])('%s stays readable in whatever colours a person picks', (style) => {
    const contrasts = pickedColors(300).map((colors) => ({ ...colors, contrast: swingContrast(style, themeVars(colors)) }));
    expect(contrasts.filter(({ contrast }) => contrast < PASSING_CONTRAST)).toEqual([]);
  });
});

describe('contrastOf', () => {
  it('writes dark on light and light on dark', () => {
    expect([contrastOf('#ffffff'), contrastOf('#000000')]).toEqual(['#111827', '#ffffff']);
  });
});
