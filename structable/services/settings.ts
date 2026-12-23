import { BehaviorSubject } from 'rxjs';
import logger from '../utils/logger';
import { STAT_KINDS, type StatKind } from '../components/tree-table/selectionStats';
import { SYSTEM_THEME_ID, type Theme } from './themes';
import { DEFAULT_SLIDESHOW_PREFS, type SlideshowPrefs } from '../components/tree-table/slideshowModel';
import { DEFAULT_AI_FILL_PREFS, type AiFillPrefs } from './aiFill/prefs';

/**
 * Preferences for behaviour that helps some people and distracts others. Kept on this device (each device
 * can differ: a phone may want tap sounds, a laptop not), live across its tabs, offline too.
 */
export type Settings = {
  /**
   * Typing a node's name like in a sheet (Enter saves, arrows move the caret) or like in an outliner: Enter starts
   * a new node below, ↑ / ↓ go on in the name above / below, Backspace in an empty name removes the node.
   */
  nameEditing: 'sheet' | 'outliner';
  /** Cells outside the name column like a spreadsheet's: Ctrl+C / X / V copy their values, Backspace clears them, Ctrl+D fills down. */
  valueCells: 'sheet' | 'nodes';
  /** Rows glide when moved, fold when collapsed, the sync status fades; off: changes show at once. */
  animations: boolean;
  /** The colours of styled text (positive, fancy, warning, negative) vibrate, drift slowly or stay still. */
  textStyleMotion: 'vibrant' | 'gentle' | 'still';
  /** After Ctrl+Z / Ctrl+Y, a short message says what was undone or redone. */
  undoMessages: boolean;
  /** A soft click when an item is tapped or clicked. */
  tapSound: boolean;
  /** A short message when a saved value breaks a validation rule (the cell is marked either way). */
  ruleWarnings: boolean;
  /** Cell text written in Markdown (**bold**, `code`, [links](…), lists) shows formatted; off: as typed. */
  markdown: boolean;
  /** Typing ( [ { in a cell also types the closing ) ] } after the caret. */
  closeBrackets: boolean;
  /** Pasting a web address into a cell inserts the page's preview (title and picture); off: the address as typed. */
  urlPreviewOnPaste: boolean;
  /**
   * A table in manual order without filters shows as one whole outline (every node under its parent, like an
   * outliner); off: in pages of rows, as when sorted or filtered (quicker to open for a very large table).
   */
  wholeOutline: boolean;
  /** A class's table also shows its subclasses' columns (greyed for items without them); off: its own and inherited ones only. */
  subclassColumns: boolean;
  /** An open tab whose app is out of date (a newer version is out) reloads by itself while out of view, nothing being edited. */
  reloadForNewVersion: boolean;
  /** After sharing with people by email, your email app opens a message to them with the link. */
  shareNotifyByEmail: boolean;
  /** What the bottom bar shows about the selected cells / nodes: sum, average, min, max, count, words, characters. */
  selectionStats: StatKind[];
  /** The colours of the app: a theme's id, or 'system' (the app's light or dark look, as the system's). */
  themeId: string;
  /** Themes the user made, newest first. */
  customThemes: Theme[];
  /** The slideshow of nodes: seconds per slide when playing, shuffled or not, with the nodes' other cells or not. */
  slideshow: SlideshowPrefs;
  /** The AI fill: the local model, and what it last did (fill cells, add columns, add rows…). */
  aiFill: AiFillPrefs;
};

export const DEFAULT_SETTINGS: Settings = {
  nameEditing: 'sheet',
  valueCells: 'sheet',
  animations: true,
  textStyleMotion: 'vibrant',
  undoMessages: true,
  tapSound: false,
  ruleWarnings: false,
  markdown: true,
  closeBrackets: true,
  urlPreviewOnPaste: true,
  wholeOutline: true,
  subclassColumns: true,
  reloadForNewVersion: true,
  shareNotifyByEmail: true,
  selectionStats: [...STAT_KINDS],
  themeId: SYSTEM_THEME_ID,
  customThemes: [],
  slideshow: DEFAULT_SLIDESHOW_PREFS,
  aiFill: DEFAULT_AI_FILL_PREFS,
};

const STORAGE_KEY = 'structable.settings';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Saved settings over the defaults; a group of settings (the slideshow's) one by one too, so one added later
 * gets its default instead of "unset".
 */
export function settingsFrom(saved: unknown): Settings {
  if (!isPlainObject(saved)) return DEFAULT_SETTINGS;
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...saved };
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    if (isPlainObject(fallback) && isPlainObject(saved[key])) merged[key] = { ...fallback, ...saved[key] };
  }
  return merged as Settings;
}

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return settingsFrom(raw ? JSON.parse(raw) : {});
  } catch (error) {
    logger.warn({ error: String(error) }, 'settings: could not read the saved settings; using the defaults');
    return DEFAULT_SETTINGS;
  }
}

export const settings$ = new BehaviorSubject<Settings>(typeof window === 'undefined' ? DEFAULT_SETTINGS : load());

export function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  const next = { ...settings$.value, [key]: value };
  settings$.next(next);
  logger.info({ key, value }, 'setting changed');
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (error) {
    logger.warn({ error: String(error) }, 'settings: could not save (kept for this tab only)');
  }
}

/** Whether things may move on screen: the Animations setting and the system's "reduce motion". */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  return settings$.value.animations && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

if (typeof window !== 'undefined') {
  // Another tab changed a setting: follow it.
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) settings$.next(load());
  });
  // CSS transitions and animations follow the settings too (`html.no-animations`, `html[data-text-style-motion]`).
  settings$.subscribe((settings) => {
    document.documentElement.classList.toggle('no-animations', !settings.animations);
    document.documentElement.dataset.textStyleMotion = settings.textStyleMotion;
  });
}
