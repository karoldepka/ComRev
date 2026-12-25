'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

/** Typing filters after this pause: a word is one question to the server, not one for each of its letters. */
const TYPING_PAUSE_MS = 250;

/** The text being typed, and when it becomes the filter: with `live` after a pause, else only when applied. */
function useTypedText(value: string, onFilter: (value: string | null) => void, live: boolean) {
  const [text, setText] = useState(value);
  /** The filter as this box gave it last, or found it. */
  const known = useRef(value);
  const waiting = useRef<{ text: string; timer: number } | null>(null);
  const filter = useRef(onFilter);
  filter.current = onFilter;

  const apply = (typed: string) => {
    window.clearTimeout(waiting.current?.timer);
    waiting.current = null;
    const next = typed.trim();
    if (next === known.current) return;
    known.current = next;
    filter.current(next || null);
  };
  const type = (typed: string) => {
    setText(typed);
    if (!live) return;
    window.clearTimeout(waiting.current?.timer);
    waiting.current = { text: typed, timer: window.setTimeout(() => apply(typed), TYPING_PAUSE_MS) };
  };
  // Changed elsewhere (its chip's ✕, "Clear filter"): the box follows.
  useEffect(() => {
    if (value === known.current) return;
    known.current = value;
    setText(value);
  }, [value]);
  // The menu closed during the pause: what was typed still counts.
  useEffect(() => () => { if (waiting.current) apply(waiting.current.text); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- reads only refs
  return { text, type, apply };
}

type Props = {
  /** The filter in force ('': none). */
  value: string;
  onFilter: (value: string | null) => void;
  /** Enter: what is typed counts now, and that was all (the menu closes). */
  onDone: () => void;
  placeholder: string;
  /** What it filters, for screen readers (the placeholder is gone with the first letter). */
  label: string;
  type?: 'text' | 'number';
  /** The rows follow the typing. Else they wait for Enter or "Apply": the first half of an exact value matches nothing. */
  live?: boolean;
};

/** The box of a filter by typed text. Escape empties it (which removes the filter); once more, it closes the menu. */
export default function TypedFilter({ value, onFilter, onDone, placeholder, label, type = 'text', live = true }: Props) {
  const { text, type: typeText, apply } = useTypedText(value, onFilter, live);
  const inputRef = useRef<HTMLInputElement>(null);
  const filled = text !== '' || value !== '';
  const clear = () => {
    typeText('');
    apply('');
    inputRef.current?.focus();
  };
  const applyAndClose = () => {
    apply(text);
    onDone();
  };
  return (
    <>
      <span className="menu-filter-field">
        <input
          ref={inputRef}
          type={type}
          placeholder={placeholder}
          aria-label={label}
          enterKeyHint="done"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => typeText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') applyAndClose();
            if (e.key === 'Escape' && filled) {
              e.preventDefault();
              e.stopPropagation();
              clear();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
        {filled && (
          <button
            type="button"
            className="menu-filter-clear"
            aria-label={`Clear: ${label}`}
            title="Clear (Esc)"
            onClick={(e) => { e.stopPropagation(); clear(); }}
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </span>
      {!live && (
        <button type="button" onClick={(e) => { e.stopPropagation(); applyAndClose(); }}>
          Apply
        </button>
      )}
    </>
  );
}
