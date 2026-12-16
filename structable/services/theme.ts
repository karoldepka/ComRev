import { BehaviorSubject } from 'rxjs';
import logger from '../utils/logger';
import { settings$, updateSetting, type Settings } from './settings';
import { themeVars, type ThemeColors, type ThemeVars } from './themeColors';
import { BUILT_IN_THEMES, DEFAULT_DARK, DEFAULT_LIGHT, SYSTEM_THEME_ID, isDarkTheme, type Theme } from './themes';
import { THEME_BOOT_KEY } from './themeBoot';

/**
 * The colours on screen: the theme picked in the settings, written as CSS variables on <html>, so everything follows
 * at once (no reload), in every tab. "Like the system" switches with the system's light / dark.
 */
const darkSystem = typeof window === 'undefined' ? null : window.matchMedia('(prefers-color-scheme: dark)');

export const allThemes = (settings: Settings): Theme[] => [...settings.customThemes, ...BUILT_IN_THEMES];

export const isCustomTheme = (settings: Settings, id: string): boolean => settings.customThemes.some((theme) => theme.id === id);

/** The theme of these settings; one that no longer exists reads as "like the system". */
export function themeOf(settings: Settings, systemIsDark: boolean): Theme {
  return allThemes(settings).find((theme) => theme.id === settings.themeId) ?? (systemIsDark ? DEFAULT_DARK : DEFAULT_LIGHT);
}

export const activeTheme$ = new BehaviorSubject<Theme>(themeOf(settings$.value, darkSystem?.matches ?? false));

export const selectTheme = (id: string): void => updateSetting('themeId', id);

/** Changes the colours on screen: of the user's own theme, or (from a built-in one) of a new own theme made from it. */
export function changeThemeColors(change: Partial<ThemeColors>): void {
  const settings = settings$.value;
  const active = activeTheme$.value;
  const colors = { ...active.colors, ...change };
  if (isCustomTheme(settings, active.id)) {
    replaceCustomTheme({ ...active, colors });
    return;
  }
  const own: Theme = { id: `own_${crypto.randomUUID().replace(/-/g, '_')}`, name: `My ${active.name}`, colors };
  updateSetting('customThemes', [own, ...settings.customThemes]);
  selectTheme(own.id);
}

export function renameCustomTheme(theme: Theme, name: string): void {
  replaceCustomTheme({ ...theme, name });
}

/** Removes an own theme; returns how to bring it back. */
export function deleteCustomTheme(theme: Theme): () => void {
  const before = settings$.value;
  updateSetting('customThemes', before.customThemes.filter((other) => other.id !== theme.id));
  if (before.themeId === theme.id) selectTheme(SYSTEM_THEME_ID);
  return () => {
    updateSetting('customThemes', [theme, ...settings$.value.customThemes]);
    selectTheme(theme.id);
  };
}

function replaceCustomTheme(theme: Theme): void {
  updateSetting('customThemes', settings$.value.customThemes.map((other) => (other.id === theme.id ? theme : other)));
}

const varsById = new Map<string, { colors: ThemeColors; vars: ThemeVars }>();

/** The CSS variables of a theme, worked out once per set of colours. */
export function varsOf(theme: Theme): ThemeVars {
  const known = varsById.get(theme.id);
  if (known?.colors === theme.colors) return known.vars;
  const vars = themeVars(theme.colors);
  varsById.set(theme.id, { colors: theme.colors, vars });
  return vars;
}

const colorSchemeOf = (theme: Theme): string => (isDarkTheme(theme) ? 'dark' : 'light');

function cssTextOf(theme: Theme): string {
  const vars = Object.entries(varsOf(theme)).map(([name, value]) => `${name}:${value}`);
  return [...vars, `color-scheme:${colorSchemeOf(theme)}`].join(';');
}

function show(theme: Theme): void {
  const { style } = document.documentElement;
  for (const [name, value] of Object.entries(varsOf(theme))) style.setProperty(name, value);
  style.setProperty('color-scheme', colorSchemeOf(theme));
  browserBarColor().content = theme.colors.background;
}

/** Phones tint the browser's own bar with it. */
function browserBarColor(): HTMLMetaElement {
  const existing = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (existing) return existing;
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  document.head.append(meta);
  return meta;
}

/** Keeps the finished CSS for the next page load, which shows it before anything else runs (themeBoot.ts). */
function rememberForNextLoad(settings: Settings): void {
  try {
    const boot = { light: cssTextOf(themeOf(settings, false)), dark: cssTextOf(themeOf(settings, true)) };
    window.localStorage.setItem(THEME_BOOT_KEY, JSON.stringify(boot));
  } catch (error) {
    logger.warn({ error: String(error) }, 'theme: could not keep the colours for the next page load');
  }
}

/** Shows the picked theme from now on, through every change of the settings or of the system. Returns how to stop. */
export function followTheme(): () => void {
  const update = () => {
    const theme = themeOf(settings$.value, darkSystem?.matches ?? false);
    const shown = activeTheme$.value;
    if (theme.id !== shown.id || theme.colors !== shown.colors || theme.name !== shown.name) activeTheme$.next(theme);
  };
  const showing = activeTheme$.subscribe(show);
  const following = settings$.subscribe((settings) => {
    update();
    rememberForNextLoad(settings);
  });
  darkSystem?.addEventListener('change', update);
  return () => {
    showing.unsubscribe();
    following.unsubscribe();
    darkSystem?.removeEventListener('change', update);
  };
}
