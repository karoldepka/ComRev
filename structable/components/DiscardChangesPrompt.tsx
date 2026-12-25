'use client';

import { createPortal } from 'react-dom';

type Props = {
  /** The editor it asks about: shown just below it. */
  editor: HTMLElement;
  onDiscard: () => void;
  onSave: () => void;
  onKeepEditing: () => void;
};

/** Keeps the focus (and the caret) in the editor: the keys there still answer the question. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/**
 * Escape in an editor with changes: asks before throwing them away. The editor keeps the focus, so the keys answer it
 * (Esc again: discard; Enter: save; typing: go on editing); the buttons do the same for a pointer or touch.
 */
export default function DiscardChangesPrompt({ editor, onDiscard, onSave, onKeepEditing }: Props) {
  const rect = editor.getBoundingClientRect();
  return createPortal(
    <div
      className="discard-changes-prompt"
      role="alert"
      style={{ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 360)) }}
      onMouseDown={keepFocus}
    >
      <span className="discard-changes-text">Exit editing? You have unsaved changes.</span>
      <span className="discard-changes-actions">
        <button type="button" className="discard-changes-discard" onClick={onDiscard}>
          Discard <kbd>Esc</kbd>
        </button>
        <button type="button" onClick={onSave}>
          Save <kbd>Enter</kbd>
        </button>
        <button type="button" onClick={onKeepEditing}>Keep editing</button>
      </span>
    </div>,
    document.body,
  );
}
