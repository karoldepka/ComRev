'use client';

import type { KeyboardEvent, ReactNode } from 'react';

export type SegmentedOption<T> = {
  value: T;
  label: ReactNode;
  /** Why it can't be chosen now (its tooltip); unset: it can. */
  disabledReason?: string;
  title?: string;
};

type Props<T> = {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is about (read by screen readers). */
  label: string;
  className?: string;
};

/**
 * A switch between a few choices, all in sight (not a dropdown): one pill per choice, the chosen one tinted.
 * ← / → move the choice (as in any radio group).
 */
export default function SegmentedControl<T>({ options, value, onChange, label, className }: Props<T>) {
  const enabled = options.filter((option) => !option.disabledReason);
  const step = (event: KeyboardEvent<HTMLButtonElement>) => {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0 || enabled.length === 0) return;
    event.preventDefault();
    const at = enabled.findIndex((option) => option.value === value);
    const next = enabled[(at + delta + enabled.length) % enabled.length];
    onChange(next.value);
    const group = event.currentTarget.parentElement;
    requestAnimationFrame(() => group?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div className={className ? `segmented ${className}` : 'segmented'} role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        <button
          key={index}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          disabled={Boolean(option.disabledReason)}
          title={option.disabledReason ?? option.title}
          className="segmented-option"
          onClick={() => onChange(option.value)}
          onKeyDown={step}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
