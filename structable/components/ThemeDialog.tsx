'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { toast } from 'sonner';
import DialogCloseButton from './ui/DialogCloseButton';
import SearchFilterPopup, { type SearchFilterItemProps } from './SearchFilterPopup';
import { actionNamed } from './actionKeywords';
import { searchList } from '../utils/listSearch';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$, type Settings } from '../services/settings';
import { isAdjusted, type ThemeColors } from '../services/themeColors';
import {
  activeTheme$, allThemes, changeThemeColors, deleteCustomTheme, isCustomTheme, renameCustomTheme, selectTheme, varsOf,
} from '../services/theme';
import { DEFAULT_DARK, DEFAULT_LIGHT, SYSTEM_THEME_ID, isDarkTheme, type Theme } from '../services/themes';

type ThemeEntry = { id: string; name: string; group: string; /** Two for "like the system": its light and its dark look. */ looks: Theme[] };

function entriesOf(settings: Settings): ThemeEntry[] {
  const groupOf = (theme: Theme) => (isCustomTheme(settings, theme.id) ? 'My themes' : isDarkTheme(theme) ? 'Dark' : 'Light');
  return [
    { id: SYSTEM_THEME_ID, name: 'Like the system', group: 'Automatic', looks: [DEFAULT_LIGHT, DEFAULT_DARK] },
    ...allThemes(settings).map((theme) => ({ id: theme.id, name: theme.name, group: groupOf(theme), looks: [theme] })),
  ];
}

/** A few lines of a table in the theme's own colours, whatever the theme of the app. */
function ThemePicture({ theme }: { theme: Theme }) {
  return (
    <span className="theme-picture" style={varsOf(theme) as CSSProperties} aria-hidden>
      <span className="theme-picture-header">Aa</span>
      <span className="theme-picture-line" />
      <span className="theme-picture-line theme-picture-selected" />
      <span className="theme-picture-button">+</span>
    </span>
  );
}

function ThemeOption({ item, context }: SearchFilterItemProps<ThemeEntry, { selectedId: string }>) {
  return (
    <>
      <span className="theme-pictures">{item.looks.map((look) => <ThemePicture key={look.id} theme={look} />)}</span>
      <span className="theme-name">
        {item.name}
        {context.selectedId === item.id && <Check aria-label="(in use)" size={14} strokeWidth={2.5} />}
      </span>
    </>
  );
}

const COLOR_FIELDS: { name: keyof ThemeColors; label: string; variable: `--${string}` }[] = [
  { name: 'background', label: 'Background', variable: '--app-bg' },
  { name: 'surface', label: 'Cells', variable: '--surface' },
  { name: 'text', label: 'Text', variable: '--app-fg' },
  { name: 'primary', label: 'Main', variable: '--color-primary' },
  { name: 'secondary', label: 'Second', variable: '--color-secondary' },
];

/** The colours on screen, each changeable; the rest (borders, muted text, text on buttons) follows by itself. */
function ColorFields({ theme }: { theme: Theme }) {
  return (
    <div className="theme-colors" role="group" aria-label="Colours">
      {COLOR_FIELDS.map(({ name, label, variable }) => (
        <label key={name} className="theme-color">
          <input
            type="color"
            value={theme.colors[name] ?? varsOf(theme)[variable]}
            onChange={(event) => changeThemeColors({ [name]: event.target.value })}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function deleteWithUndo(theme: Theme): void {
  const restore = deleteCustomTheme(theme);
  toast(`Theme “${theme.name}” deleted`, { action: { label: 'Undo', onClick: restore } });
}

function OwnThemeFields({ theme }: { theme: Theme }) {
  return (
    <div className="theme-own">
      <input
        className="theme-own-name"
        aria-label="Name of this theme"
        value={theme.name}
        onChange={(event) => renameCustomTheme(theme, event.target.value)}
      />
      <button type="button" className="dialog-btn-secondary" onClick={() => deleteWithUndo(theme)}>Delete</button>
    </div>
  );
}

function ThemeEditor() {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const theme = useBehaviorSubject(activeTheme$, DEFAULT_LIGHT);
  const own = isCustomTheme(settings, theme.id);
  return (
    <div className="theme-editor">
      <ColorFields theme={theme} />
      {own ? <OwnThemeFields theme={theme} /> : <p className="settings-description">Change a colour to make your own theme from {theme.name}.</p>}
      {own && isAdjusted(theme.colors) && (
        <p className="settings-description">Some colours are shown lighter or darker than picked, so they stay readable on this background.</p>
      )}
    </div>
  );
}

/** Pick or make a theme; every choice shows on the whole app at once, so the dialog stands aside and nothing is dimmed. */
export default function ThemeDialog({ onClose }: { onClose: () => void }) {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const [query, setQuery] = useState('');
  const { items: entries, closest } = searchList(entriesOf(settings), query, (entry) => actionNamed(entry.name, entry.group));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return createPortal(
    <div className="dialog-backdrop theme-dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog theme-dialog" role="dialog" aria-modal="true" aria-label="Themes" onMouseDown={(event) => event.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Themes</h2>
        <ThemeEditor />
        <SearchFilterPopup
          query={query}
          onQueryChange={setQuery}
          placeholder="Find a theme"
          label="Find a theme"
          items={entries}
          closest={closest}
          itemKey={(entry) => entry.id}
          ItemComponent={ThemeOption}
          context={{ selectedId: settings.themeId }}
          onSelect={(entry) => selectTheme(entry.id)}
          groupLabel={(entry) => entry.group}
          resetKey={query}
          autoFocus
          onEscape={onClose}
          escapeClearsFirst
          className="theme-popup"
          listClassName="theme-list"
          optionClassName="theme-option"
          emptyContent={<p className="settings-description">No theme matches “{query}”.</p>}
        />
      </div>
    </div>,
    document.body,
  );
}
