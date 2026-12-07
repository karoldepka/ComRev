'use client';

import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$, updateSetting, type Settings } from '../services/settings';
import { previewTapSound } from '../services/tapSound';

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

function Toggle({ name, label }: { name: 'animations' | 'undoMessages' | 'tapSound'; label: string }) {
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

const ENTER_CHOICES: { value: Settings['enterInName']; label: string }[] = [
  { value: 'save', label: 'Save (stay on the cell)' },
  { value: 'new-node', label: 'Save, new node below (outliners)' },
];

/** Preferences for behaviour that suits some people and distracts others; kept on this device. */
export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog settings-dialog" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="dialog-title">Settings</h2>
        <p className="dialog-context">For this device; changes apply at once.</p>
        <div className="settings-list">
          <Setting
            label="Enter while typing a node's name"
            description="Enter saves what you typed. Outliner style: it also starts a new node right below, ready to type (Ctrl+Enter does that in either case)."
          >
            <select
              aria-label="Enter while typing a node's name"
              value={settings.enterInName}
              onChange={(event) => updateSetting('enterInName', event.target.value as Settings['enterInName'])}
            >
              {ENTER_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
            </select>
          </Setting>
          <Setting
            label="Animations"
            description="Moved rows glide to their new place, collapsing folds, the sync status fades. Off: every change shows at once. (Your system's “reduce motion” turns them off too.)"
          >
            <Toggle name="animations" label="Animations" />
          </Setting>
          <Setting
            label="Say what was undone"
            description="After Ctrl+Z or Ctrl+Y, a short message names what was undone or redone."
          >
            <Toggle name="undoMessages" label="Say what was undone" />
          </Setting>
          <Setting
            label="Tap sound"
            description="A soft click when you tap or click an item (a row, a link to a node, a breadcrumb, a pin)."
          >
            <Toggle name="tapSound" label="Tap sound" />
          </Setting>
        </div>
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
