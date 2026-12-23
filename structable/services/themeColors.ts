import { colord, extend } from 'colord';
import a11yPlugin from 'colord/plugins/a11y';
import type { CellColor } from './viewColors';

extend([a11yPlugin]);

/**
 * A theme as a person describes it: a few colours. Everything else (borders, muted text, hover, text on coloured
 * buttons…) is worked out from them by `themeVars`, so any choice of colours stays readable.
 */
export type ThemeColors = {
  /** Behind everything. */
  background: string;
  /** Cells, dialogs and menus; by default close to the background. */
  surface?: string;
  text: string;
  /** Buttons, links, the cursor. */
  primary: string;
  /** Selection and syncing; by default the opposite of `primary` on the colour wheel. */
  secondary?: string;
};

export type ThemeVars = Record<`--${string}`, string>;

const WHITE = '#ffffff';
const INK = '#111827';
/** WCAG: body text, and large text / parts of controls. */
const TEXT_CONTRAST = 4.5;
const PART_CONTRAST = 3;
/** Small signs (status dots, errors) glow a little on a dark background. */
const BRIGHT_CONTRAST = 6;
const MIX_STEP = 0.06;

export const isDarkColor = (color: string): boolean => colord(color).contrast(WHITE) > colord(color).contrast('#000000');

/** Text to put on `background`: white while that reads well, else dark ink. */
export function contrastOf(background: string): string {
  const known = contrasts.get(background);
  if (known) return known;
  const contrast = colord(background).contrast(WHITE) >= PART_CONTRAST ? WHITE : INK;
  contrasts.set(background, contrast);
  return contrast;
}

/** Asked again for every class chip drawn. */
const contrasts = new Map<string, string>();

/** The style of a chip or badge in `color` (none: the primary colour), with text that reads well on it. */
export function coloredStyle(color: string | null | undefined): { background: string; color: string } {
  if (!color) return { background: 'var(--color-primary)', color: 'var(--color-primary-contrast)' };
  return { background: color, color: contrastOf(color) };
}

/** `color`, moved away from the first of `backgrounds` (towards white or black) only as far as needed to stand out from all of them. */
function readableOnAll(color: string, backgrounds: string[], ratio: number): string {
  const towards = isDarkColor(backgrounds[0]) ? WHITE : '#000000';
  for (let amount = 0; amount < 1; amount += MIX_STEP) {
    const candidate = mix(color, towards, amount);
    if (backgrounds.every((background) => colord(candidate).contrast(background) >= ratio)) return candidate;
  }
  return towards;
}

export const readableOn = (color: string, background: string, ratio: number): string => readableOnAll(color, [background], ratio);

/** `amount` (0–1) of the way from `from` to `to`, as CSS `color-mix(in srgb, …)` (keeps blue blue, not purple). */
function mix(from: string, to: string, amount: number): string {
  const [start, end] = [colord(from).toRgb(), colord(to).toRgb()];
  const between = (channel: 'r' | 'g' | 'b') => start[channel] + (end[channel] - start[channel]) * amount;
  return colord({ r: between('r'), g: between('g'), b: between('b') }).toHex();
}

const fade = (color: string, opacity: number): string => colord(color).alpha(opacity).toRgbString();

const oppositeOf = (color: string): string => colord(color).rotate(180).toHex();

/** What keeps its meaning in every theme: only its lightness follows the background. */
const STATUS_COLORS = { danger: '#dc2626', success: '#16a34a', cyan: '#0891b2', warning: '#f59e0b' } as const;

const softOf = (surface: string, text: string, dark: boolean): string => mix(surface, text, dark ? 0.08 : 0.025);

function surfaceVars(surface: string, text: string, dark: boolean): ThemeVars {
  const soft = softOf(surface, text, dark);
  const raised = dark ? mix(surface, text, 0.06) : surface;
  const header = mix(surface, text, dark ? 0.08 : 0.05);
  const behindText = [surface, soft, raised, header];
  return {
    '--surface': surface,
    '--surface-raised': fade(raised, 0.96),
    '--surface-soft': soft,
    '--surface-chrome': fade(soft, 0.78),
    '--surface-sticky': fade(surface, 0.74),
    '--surface-header': header,
    '--text-muted': readableOnAll(mix(text, surface, 0.3), behindText, TEXT_CONTRAST),
    '--text-subtle': readableOnAll(mix(text, surface, 0.5), behindText, TEXT_CONTRAST),
    '--border': mix(surface, text, dark ? 0.17 : 0.11),
    '--border-strong': mix(surface, text, dark ? 0.27 : 0.2),
  };
}

/** How much of an accent tints the background of its own text (the conflict mark, a page link): CSS mixes the same. */
const ACCENT_TINT = 0.16;

function accentVars(primary: string, secondary: string, surface: string, soft: string, dark: boolean): ThemeVars {
  const asText = (accent: string) =>
    readableOnAll(accent, [surface, soft].flatMap((behind) => [behind, mix(behind, accent, ACCENT_TINT)]), TEXT_CONTRAST);
  return {
    '--color-primary': primary,
    '--color-primary-hover': mix(primary, dark ? WHITE : '#000000', 0.14),
    '--color-secondary': secondary,
    '--color-primary-text': asText(primary),
    '--color-secondary-text': asText(secondary),
    '--highlight': fade(secondary, dark ? 0.11 : 0.07),
    '--highlight-strong': fade(secondary, dark ? 0.18 : 0.12),
    '--selection-bg': mix(surface, secondary, dark ? 0.26 : 0.13),
    '--header-selection-bg': mix(surface, secondary, dark ? 0.38 : 0.2),
  };
}

function statusVars(surface: string, dark: boolean): ThemeVars {
  const danger = readableOn(STATUS_COLORS.danger, surface, dark ? BRIGHT_CONTRAST : TEXT_CONTRAST);
  const partContrast = dark ? BRIGHT_CONTRAST : PART_CONTRAST;
  return {
    '--danger': danger,
    '--danger-hover': mix(danger, dark ? WHITE : '#000000', 0.14),
    '--success': readableOn(STATUS_COLORS.success, surface, partContrast),
    '--cyan': readableOn(STATUS_COLORS.cyan, surface, partContrast),
    '--warning': readableOn(STATUS_COLORS.warning, surface, dark ? PART_CONTRAST : 2),
  };
}

/**
 * The text styles' own colours (utils/textStyles.ts): what they mean stays, their lightness follows the theme. A
 * little more contrast than text needs, as they swing around the colour wheel (`--style-turn` in app/globals.css).
 */
const TEXT_STYLE_COLORS = { positive: '#16a34a', warning: '#eab308', negative: '#dc2626' } as const;
/** How strongly each tints its background: a warning is the yellow one. */
const TEXT_STYLE_TINTS = { positive: 0.12, warning: 0.32, negative: 0.11 } as const;
const TEXT_STYLE_CONTRAST = 4.75;
const FANCY_CONTRAST = 5.3;
const FANCY_HUE_TURN = -50;

function textStyleVars(surface: string, accents: ThemeVars, dark: boolean): ThemeVars {
  const vars: ThemeVars = {};
  for (const name of ['positive', 'warning', 'negative'] as const) {
    const tint = mix(surface, TEXT_STYLE_COLORS[name], TEXT_STYLE_TINTS[name] * (dark ? 0.75 : 1));
    vars[`--text-${name}-bg`] = tint;
    vars[`--text-${name}`] = readableOnAll(TEXT_STYLE_COLORS[name], [surface, tint], dark ? BRIGHT_CONTRAST : TEXT_STYLE_CONTRAST);
  }
  // Fancy has no background of its own: it is read on the cell, selected or not.
  const behind = [surface, accents['--selection-bg']];
  const readable = (color: string) => readableOnAll(color, behind, FANCY_CONTRAST);
  const primary = accents['--color-primary'];
  vars['--text-fancy-from'] = readable(primary);
  vars['--text-fancy-via'] = readable(colord(primary).rotate(FANCY_HUE_TURN).toHex());
  vars['--text-fancy-to'] = readable(accents['--color-secondary']);
  return vars;
}

/** Cells coloured by their values (services/viewColors.ts): the colour, and how strongly it tints a light and a dark cell. */
const CELL_TINTS: Record<CellColor, [color: string, light: number, dark: number]> = {
  red: ['#ef4444', 0.12, 0.2],
  orange: ['#f97316', 0.14, 0.18],
  yellow: ['#facc15', 0.2, 0.16],
  green: ['#16a34a', 0.12, 0.2],
  blue: ['#2563eb', 0.12, 0.22],
  purple: ['#7c3aed', 0.12, 0.22],
  gray: ['#6b7280', 0.13, 0.3],
};

/** The background of every cell colour, no stronger than `text` stays readable on. */
function cellColorVars(surface: string, text: string, dark: boolean): ThemeVars {
  const tint = (color: string, strongest: number): string => {
    let amount = strongest;
    while (amount > 0 && colord(text).contrast(mix(surface, color, amount)) < TEXT_CONTRAST) amount -= 0.02;
    return mix(surface, color, Math.max(amount, 0));
  };
  return Object.fromEntries(Object.entries(CELL_TINTS).map(([name, [color, light, inDark]]) => [`--cell-${name}`, tint(color, dark ? inDark : light)]));
}

/** The marker's yellow behind highlighted text, as strong as `text` stays readable on it. */
function highlightOf(surface: string, text: string, dark: boolean): string {
  const [color, strongest] = dark ? ['#eab308', 0.38] : ['#fbbf24', 0.45];
  let opacity = strongest;
  while (opacity > 0.15 && colord(text).contrast(mix(surface, color, opacity)) < TEXT_CONTRAST) opacity -= 0.03;
  return fade(color, Math.round(opacity * 100) / 100);
}

function shadowVars(dark: boolean): ThemeVars {
  const shade = (opacity: number) => (dark ? `rgba(0, 0, 0, ${opacity})` : `rgba(15, 23, 42, ${opacity / 3})`);
  return {
    '--shadow-panel': `0 8px 32px ${shade(0.45)}`,
    '--shadow-popover': `0 18px 56px ${shade(0.48)}`,
    '--shadow-sticky': `2px 0 6px -2px ${shade(0.24)}`,
  };
}

/** Whether the picked text or accent colours had to be made lighter or darker to stay readable. */
export function isAdjusted(colors: ThemeColors): boolean {
  const vars = themeVars(colors);
  const shown: [string | undefined, string][] = [
    [colors.text, vars['--app-fg']], [colors.primary, vars['--color-primary']], [colors.secondary, vars['--color-secondary']],
  ];
  return shown.some(([picked, used]) => picked !== undefined && colord(picked).toHex() !== used);
}

/** Colours that carry text or icons: each gets `<name>-contrast`, the colour to write on it. */
const CARRY_TEXT = [
  '--app-bg', '--surface', '--color-primary', '--color-primary-hover', '--color-secondary', '--danger', '--danger-hover',
  '--success', '--cyan', '--warning', '--selection-bg', '--header-selection-bg',
] as const;

/** Every CSS variable of a theme (app/globals.css holds the same names for the moment before this runs). */
export function themeVars(colors: ThemeColors): ThemeVars {
  const dark = isDarkColor(colors.background);
  const surface = colors.surface ?? (dark ? colors.background : mix(colors.background, WHITE, 0.7));
  const primary = readableOn(colors.primary, surface, PART_CONTRAST);
  const secondary = readableOn(colors.secondary ?? oppositeOf(colors.primary), surface, PART_CONTRAST);
  const accents = accentVars(primary, secondary, surface, softOf(surface, colors.text, dark), dark);
  const text = readableOnAll(colors.text, [surface, colors.background, accents['--selection-bg'], accents['--header-selection-bg']], TEXT_CONTRAST);
  const vars: ThemeVars = {
    '--app-bg': colord(colors.background).toHex(),
    '--app-fg': text,
    ...surfaceVars(surface, text, dark),
    ...accents,
    ...statusVars(surface, dark),
    ...cellColorVars(surface, text, dark),
    ...textStyleVars(surface, accents, dark),
    ...shadowVars(dark),
    '--text-highlight': highlightOf(surface, text, dark),
  };
  for (const name of CARRY_TEXT) vars[`${name}-contrast`] = contrastOf(vars[name]);
  return vars;
}
