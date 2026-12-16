import { useEffect, useEffectEvent } from 'react';

const TEXT_FIELD = 'input, textarea, select, [contenteditable="true"]';

/**
 * Ctrl+Alt+N (Cmd+Alt+N on a Mac). On keyboards where right Alt types letters (Polish: ń) Windows reports both
 * alike, so in a text field such a press stays a letter.
 */
function isNewItemShortcut(e: KeyboardEvent): boolean {
  if (e.code !== 'KeyN' || e.shiftKey) return false;
  if (e.metaKey && e.altKey) return true;
  if (!(e.ctrlKey && e.altKey) && !e.getModifierState('AltGraph')) return false;
  const typing = e.target instanceof Element && e.target.closest(TEXT_FIELD) !== null;
  return !typing || e.key.toLowerCase() === 'n';
}

/** Runs `onNew` on the shortcut, wherever the focus is, unless a dialog is open. */
export function useNewItemShortcut(onNew: () => void): void {
  const run = useEffectEvent(onNew);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isNewItemShortcut(e) || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation(); // not also typed into the search
      run();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
