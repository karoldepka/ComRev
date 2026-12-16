/**
 * Checks the colours of every built-in theme: npx tsx scripts/check-themes.ts
 * `--write` puts the default light and dark colours into app/globals.css (shown until the app runs).
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { colord, extend } from 'colord';
import a11yPlugin from 'colord/plugins/a11y';
import { contrastOf, themeVars, type ThemeVars } from '../services/themeColors';
import { BUILT_IN_THEMES, DEFAULT_DARK, DEFAULT_LIGHT } from '../services/themes';

extend([a11yPlugin]);

/** [text, background, least contrast]: body text 4.5, large text and parts of controls 3 (WCAG AA). */
const READABLE: [string, string, number][] = [
  ['--app-fg', '--surface', 4.5], ['--app-fg', '--app-bg', 4.5], ['--app-fg', '--surface-header', 4.5],
  ['--app-fg', '--selection-bg', 4.5], ['--app-fg', '--header-selection-bg', 4.5],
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

function checkReadable(name: string, vars: ThemeVars): string[] {
  const value = (variable: string) => vars[variable as keyof ThemeVars];
  return READABLE.flatMap(([text, background, least]) => {
    const contrast = colord(value(text)).contrast(value(background));
    return contrast >= least ? [] : [`${name}: ${text} on ${background} has contrast ${contrast}, needs ${least}`];
  });
}

/** Fancy text is a gradient: the colours between its stops have to be readable too. */
function checkFancy(name: string, vars: ThemeVars): string[] {
  const stops = (['from', 'via', 'to'] as const).map((stop) => colord(vars[`--text-fancy-${stop}`]).toRgb());
  const between = (start: typeof stops[0], end: typeof stops[0], at: number) =>
    colord({ r: start.r + (end.r - start.r) * at, g: start.g + (end.g - start.g) * at, b: start.b + (end.b - start.b) * at });
  return [0, 1].flatMap((part) => [0.2, 0.35, 0.5, 0.65, 0.8].flatMap((at) => {
    const contrast = between(stops[part], stops[part + 1], at).contrast(vars['--surface']);
    return contrast >= 4 ? [] : [`${name}: fancy text between colours ${part} and ${part + 1} has contrast ${contrast}`];
  }));
}

const CSS_FILE = 'app/globals.css';
const block = (vars: ThemeVars, indent: string) => Object.entries(vars).map(([name, value]) => `${indent}${name}: ${value};`).join('\n');
const between = (from: string, to: string) => new RegExp(`(${from}\\n)[\\s\\S]*?(\\n *${to})`);
const DEFAULTS: [RegExp, string][] = [
  [between('/\\* Structable Light: generated[^\\n]*', '/\\* end of Structable Light'), block(themeVars(DEFAULT_LIGHT.colors), '    ')],
  [between('/\\* Structable Dark: generated[^\\n]*', '/\\* end of Structable Dark'), block(themeVars(DEFAULT_DARK.colors), '      ')],
];

function withDefaults(css: string): string {
  return DEFAULTS.reduce((text, [place, vars]) => {
    assert.match(text, place, 'the marked place in globals.css');
    return text.replace(place, (_, start: string, end: string) => start + vars + end);
  }, css);
}

const saved = readFileSync(CSS_FILE, 'utf8');
const css = saved.replace(/\r\n/g, '\n');
if (process.argv.includes('--write')) {
  const next = withDefaults(css);
  writeFileSync(CSS_FILE, saved.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
} else {
  assert.equal(css, withDefaults(css), 'globals.css has other default colours: run with --write');
}

assert.equal(contrastOf('#ffffff'), '#111827');
assert.equal(contrastOf('#000000'), '#ffffff');
assert.equal(BUILT_IN_THEMES.length, 30);
assert.equal(new Set(BUILT_IN_THEMES.map((theme) => theme.id)).size, 30, 'ids are unique');
const problems = BUILT_IN_THEMES.flatMap((theme) => [checkReadable, checkFancy].flatMap((check) => check(theme.name, themeVars(theme.colors))));
assert.deepEqual(problems, []);
console.log(`themes: ${BUILT_IN_THEMES.length} readable`);
