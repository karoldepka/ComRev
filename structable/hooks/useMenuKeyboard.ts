'use client';

import { useEffect, type KeyboardEvent, type RefObject } from 'react';

/** Items the keys move between: enabled and not filtered out. */
export const ITEM_SELECTOR = 'button:not(:disabled):not([hidden]), a[href]:not([hidden])';
const TEXT_INPUT_SELECTOR = 'input, textarea, select, [contenteditable], [role="textbox"]';

type Options = {
  /** Focus the first item when the menu opens (menus are keyboard-first; mouse users are unaffected). */
  focusOnOpen?: boolean;
  /** Changes when the menu's content changes (e.g. a submenu mode), to focus its first item again. */
  focusKey?: unknown;
  /** Escape closes the menu (the caller returns focus to where the user was). */
  onClose?: () => void;
  /** A typed character filters the menu (instead of the first-letter jump). */
  onTypeToFilter?: (character: string) => void;
};

/**
 * Keyboard navigation for a menu of buttons: ↑/↓ (wrapping), Home/End, Tab/Shift+Tab, first-letter jump
 * (repeat the letter to cycle, like Windows menus), Enter/Space activate (native buttons), Escape closes.
 * Keys typed into a text field inside the menu (filter, note) are left alone, except Escape.
 */
export function useMenuKeyboard(ref: RefObject<HTMLElement | null>, { focusOnOpen = true, focusKey, onClose, onTypeToFilter }: Options = {}) {
  useEffect(() => {
    if (!focusOnOpen) return;
    const timer = window.setTimeout(() => ref.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [focusOnOpen, focusKey, ref]);

  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && onClose) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.target instanceof HTMLElement && e.target.closest(TEXT_INPUT_SELECTOR)) return;
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []);
    if (items.length === 0) return;
    const current = items.findIndex((item) => item === document.activeElement);
    const focusAt = (index: number) => {
      e.preventDefault();
      e.stopPropagation();
      items[(index + items.length) % items.length]?.focus({ preventScroll: true });
    };
    const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
    const backward = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
    if (forward) return focusAt(current < 0 ? 0 : current + 1);
    if (backward) return focusAt(current < 0 ? items.length - 1 : current - 1);
    if (e.key === 'Home') return focusAt(0);
    if (e.key === 'End') return focusAt(items.length - 1);
    const printable = e.key.length === 1 && /\p{L}|\p{N}/u.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (printable && onTypeToFilter) {
      e.preventDefault();
      e.stopPropagation();
      onTypeToFilter(e.key);
      return;
    }
    // First-letter jump: the next item (after the focused one) whose label starts with the letter.
    if (printable) {
      const letter = e.key.toLocaleLowerCase();
      for (let step = 1; step <= items.length; step++) {
        const index = (Math.max(current, -1) + step) % items.length;
        if ((items[index].textContent ?? '').trim().toLocaleLowerCase().startsWith(letter)) return focusAt(index);
      }
    }
  };
}
