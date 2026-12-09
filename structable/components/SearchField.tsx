'use client';

import type { KeyboardEvent, RefObject } from 'react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Accessible name (the placeholder disappears once typing starts). */
  label: string;
  /** Enter: take the first match. */
  onSubmit?: () => void;
  /** ↓: move into the results. */
  onArrowDown?: () => void;
  /** Escape with nothing typed (with text typed, Escape clears it first). */
  onEscape?: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Take the keyboard when shown (a dialog whose first job is finding something). */
  autoFocus?: boolean;
};

/**
 * The search box of every search popover (node pickers, menus): one look and the same keys everywhere —
 * Enter takes the first match, ↓ moves into the results, Escape clears, then closes.
 */
export default function SearchField({ value, onChange, placeholder, label, onSubmit, onArrowDown, onEscape, inputRef, autoFocus }: Props) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const handled = (action: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    if (e.key === 'Enter' && onSubmit) handled(onSubmit);
    else if (e.key === 'ArrowDown' && onArrowDown) handled(onArrowDown);
    else if (e.key === 'Escape' && value) handled(() => onChange(''));
    else if (e.key === 'Escape' && onEscape) handled(onEscape);
  };
  return (
    <input
      ref={inputRef}
      autoFocus={autoFocus}
      type="search"
      className="search-field"
      enterKeyHint="go"
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
