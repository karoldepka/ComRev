'use client';

import type { AriaAttributes, AriaRole, KeyboardEvent, RefObject } from 'react';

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
  /** ↑: move through the results while keeping focus in the search box. */
  onArrowUp?: () => void;
  /** Escape with nothing typed (with text typed, Escape clears it first). */
  onEscape?: () => void;
  /** Keep the menu convention, or close immediately when a popup supplies an escape handler. */
  escapeClearsFirst?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Take the keyboard when shown (a dialog whose first job is finding something). */
  autoFocus?: boolean;
  role?: AriaRole;
  ariaExpanded?: AriaAttributes['aria-expanded'];
  ariaControls?: AriaAttributes['aria-controls'];
  ariaActiveDescendant?: AriaAttributes['aria-activedescendant'];
};

/**
 * The search box of every search popover (node pickers, menus): one look and the same keys everywhere —
 * Enter takes the first match, ↓ moves into the results, Escape clears, then closes.
 */
export default function SearchField({
  value, onChange, placeholder, label, onSubmit, onArrowDown, onArrowUp, onEscape, inputRef, autoFocus,
  role, ariaExpanded, ariaControls, ariaActiveDescendant, escapeClearsFirst = true,
}: Props) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const handled = (action: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    if (e.key === 'Enter' && onSubmit) handled(onSubmit);
    else if (e.key === 'ArrowDown' && onArrowDown) handled(onArrowDown);
    else if (e.key === 'ArrowUp' && onArrowUp) handled(onArrowUp);
    else if (e.key === 'Escape' && onEscape && !escapeClearsFirst) handled(onEscape);
    else if (e.key === 'Escape' && value && escapeClearsFirst) handled(() => onChange(''));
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
      role={role}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      aria-activedescendant={ariaActiveDescendant}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
