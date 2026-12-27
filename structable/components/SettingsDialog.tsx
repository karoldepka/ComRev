'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$, updateSetting, type Settings } from '../services/settings';
import { previewTapSound } from '../services/tapSound';
import { allThemes, selectTheme } from '../services/theme';
import { SYSTEM_THEME_ID } from '../services/themes';
import { actionNamed } from './actionKeywords';
import { searchList } from '../utils/listSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from './SearchFilterPopup';

function Setting({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  return (
    <div className="settings-item">
      <div className="settings-text">
        <div className="settings-label">{label}</div>
        <p className="settings-description">{description}</p>
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

type ToggleName = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

function Toggle({ name, label }: { name: ToggleName; label: string }) {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={settings[name]}
      onChange={(event) => {
        updateSetting(name, event.target.checked);
        if (name === 'tapSound' && event.target.checked) previewTapSound();
      }}
    />
  );
}

function ThemeChoice() {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  return (
    <select aria-label="Theme" value={settings.themeId} onChange={(event) => selectTheme(event.target.value)}>
      <option value={SYSTEM_THEME_ID}>Like the system</option>
      {allThemes(settings).map((theme) => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
    </select>
  );
}

const NAME_EDITING_CHOICES: { value: Settings['nameEditing']; label: string }[] = [
  { value: 'sheet', label: 'Like a sheet' },
  { value: 'outliner', label: 'Like an outliner' },
];

const VALUE_CELL_CHOICES: { value: Settings['valueCells']; label: string }[] = [
  { value: 'sheet', label: 'Like a spreadsheet' },
  { value: 'nodes', label: 'Act on the nodes' },
];

const TEXT_STYLE_MOTION_CHOICES: { value: Settings['textStyleMotion']; label: string }[] = [
  { value: 'vibrant', label: 'Vibrates' },
  { value: 'gentle', label: 'Drifts slowly' },
  { value: 'still', label: 'Stays still' },
];

function Choice<K extends 'nameEditing' | 'valueCells' | 'textStyleMotion'>({ name, label, choices }: {
  name: K; label: string; choices: { value: Settings[K]; label: string }[];
}) {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  return (
    <select aria-label={label} value={settings[name]} onChange={(event) => updateSetting(name, event.target.value as Settings[K])}>
      {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  );
}

type SettingEntry = { label: string; description: string; control: ReactNode };

function SettingItem({ item }: SearchFilterItemProps<SettingEntry>) {
  return <Setting label={item.label} description={item.description}>{item.control}</Setting>;
}

/** Every setting, in the order shown; the search matches words of the label and the description. */
const SETTINGS: SettingEntry[] = [
  {
    label: 'Theme',
    description:
      'The colours of the app: light, dark or your own. “Like the system” is light or dark as your device is. Pictures of all themes, and your own colours: ☰ → Themes…',
    control: <ThemeChoice />,
  },
  {
    label: "Typing a node's name",
    description:
      'Like a sheet: Enter saves, the arrow keys move within the text. Like an outliner: Enter saves and starts a new node below, ↑ / ↓ carry on typing in the node above / below, Backspace in an empty name removes it.',
    control: <Choice name="nameEditing" label="Typing a node's name" choices={NAME_EDITING_CHOICES} />,
  },
  {
    label: 'Cells outside the name column',
    description:
      'Like a spreadsheet: Ctrl+C / Ctrl+X / Ctrl+V copy and paste their values (to and from Google Sheets, Excel…), Backspace clears them, Ctrl+D fills down, Alt+R fills right. Act on the nodes: Ctrl+C / X / V copy and paste whole nodes there too.',
    control: <Choice name="valueCells" label="Cells outside the name column" choices={VALUE_CELL_CHOICES} />,
  },
  {
    label: 'Animations',
    description:
      'Moved rows glide to their new place, collapsing folds, the sync status fades. Off: every change shows at once. (Your system\'s “reduce motion” turns them off too.)',
    control: <Toggle name="animations" label="Animations" />,
  },
  {
    label: 'Colours of styled text',
    description:
      'Positive, fancy, warning and negative text (Ctrl+Shift+1 to 4): its colours vibrate, drift slowly or stay still. With Animations off they stay still too.',
    control: <Choice name="textStyleMotion" label="Colours of styled text" choices={TEXT_STYLE_MOTION_CHOICES} />,
  },
  {
    label: 'Say what was undone',
    description:
      'After Ctrl+Z or Ctrl+Y, a short message names what was undone or redone.',
    control: <Toggle name="undoMessages" label="Say what was undone" />,
  },
  {
    label: 'Tap sound',
    description:
      'A soft click when you tap or click an item (a row, a link to a node, a breadcrumb, a pin).',
    control: <Toggle name="tapSound" label="Tap sound" />,
  },
  {
    label: 'Warn when a value breaks a rule',
    description:
      'A short message when a value you save breaks a column\'s or row\'s validation rule. Off: the cell is only marked (the value is kept either way).',
    control: <Toggle name="ruleWarnings" label="Warn when a value breaks a rule" />,
  },
  {
    label: 'Markdown',
    description:
      'Text written in Markdown shows formatted: **bold**, *italic*, ~~struck~~, `code`, [links](https://…), lists, headings. Editing shows it as typed. Off: always as typed.',
    control: <Toggle name="markdown" label="Markdown" />,
  },
  {
    label: 'Close brackets',
    description:
      'Typing ( [ or { in a cell also types the closing ) ] or } after the caret (around selected text: brackets it). Typing the closer next to one steps over it.',
    control: <Toggle name="closeBrackets" label="Close brackets" />,
  },
  {
    label: 'Link previews',
    description:
      'Pasting a web address into a cell inserts the page as a preview: its title (which you can edit) and picture. Ctrl+Shift+V pastes the address as typed.',
    control: <Toggle name="urlPreviewOnPaste" label="Link previews" />,
  },
  {
    label: 'Whole outline',
    description:
      'A table in manual order, without filters, shows every node under its parent on one page, as in an outliner. Off: in pages of rows, as when sorted or filtered (a very large table opens quicker).',
    control: <Toggle name="wholeOutline" label="Whole outline" />,
  },
  {
    label: 'Subclasses’ columns',
    description:
      'A class’s table also shows the columns of its subclasses, after its own (and its superclasses’ before them); cells of items without that attribute show greyed. Off: only the columns its items all have.',
    control: <Toggle name="subclassColumns" label="Subclasses’ columns" />,
  },
  {
    label: 'Update open tabs',
    description:
      'When a newer version of the app is out, a tab you are not looking at (for a minute, nothing being edited) reloads by itself; what you changed is kept on this device first, so nothing is lost. Off: tabs only show a notice with a Reload button.',
    control: <Toggle name="reloadForNewVersion" label="Update open tabs" />,
  },
  {
    label: 'Email when sharing',
    description:
      'After you share with people by email, your email app opens a message to them with the link and what they can do (you send it). Off: they find it under “Shared with me”.',
    control: <Toggle name="shareNotifyByEmail" label="Email when sharing" />,
  },
];

/** Preferences for behaviour that suits some people and distracts others; kept on this device. */
export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const { items: shown, closest } = searchList(SETTINGS, query, (setting) => actionNamed(setting.label, setting.description));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog settings-dialog" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Settings</h2>
        <p className="dialog-context">For this device; changes apply at once.</p>
        <SearchFilterPopup
          query={query}
          onQueryChange={setQuery}
          placeholder="Find a setting"
          label="Find a setting"
          items={shown}
          closest={closest}
          itemKey={(setting) => setting.label}
          ItemComponent={SettingItem}
          context={undefined}
          selectable={false}
          autoFocus
          onEscape={onClose}
          listClassName="settings-list"
          emptyContent={shown.length === 0 ? <p className="settings-description">No setting matches “{query}”.</p> : null}
        />
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
