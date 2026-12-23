import { themeVars, type ThemeVars } from '../services/themeColors';
import { DEFAULT_DARK, DEFAULT_LIGHT } from '../services/themes';

/** Holds the default light and dark colours too, for the moment before the app runs. */
export const THEME_CSS_FILE = 'app/globals.css';

const block = (vars: ThemeVars, indent: string) => Object.entries(vars).map(([name, value]) => `${indent}${name}: ${value};`).join('\n');
const between = (from: string, to: string) => new RegExp(`(${from}\\n)[\\s\\S]*?(\\n *${to})`);
const DEFAULTS: [RegExp, string][] = [
  [between('/\\* Structable Light: generated[^\\n]*', '/\\* end of Structable Light'), block(themeVars(DEFAULT_LIGHT.colors), '    ')],
  [between('/\\* Structable Dark: generated[^\\n]*', '/\\* end of Structable Dark'), block(themeVars(DEFAULT_DARK.colors), '      ')],
];

/** `css` (THEME_CSS_FILE, with plain line feeds) with the colours the default themes have now. */
export function withDefaultColors(css: string): string {
  return DEFAULTS.reduce((text, [place, vars]) => {
    if (!place.test(text)) throw new Error(`no place for the default colours in ${THEME_CSS_FILE}: ${place.source}`);
    return text.replace(place, (_, start: string, end: string) => start + vars + end);
  }, css);
}
