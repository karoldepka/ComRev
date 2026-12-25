'use client';

import { useLayoutEffect, useRef } from 'react';

type Props = {
  /** The values an `in a|b|c` rule allows. */
  options: string[];
  onPick: (option: string) => void;
};

/**
 * Keeps `strip` right under the cell editor next to it (which grows downward over the rows as text is typed), or under
 * the floating one (a phone's, on <body>, moving with its cell): then over everything too.
 */
function useBelowEditor(strip: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = strip.current;
    const editor = element?.parentElement?.querySelector<HTMLElement>('.cell-editor')
      ?? document.querySelector<HTMLElement>('.cell-editor-floating');
    if (!element || !editor) return;
    const floating = editor.classList.contains('cell-editor-floating');
    element.classList.toggle('rule-options-floating', floating);
    const place = () => {
      const origin = floating ? { top: 0, left: 0 } : (element.offsetParent ?? element.parentElement)?.getBoundingClientRect();
      const box = editor.getBoundingClientRect();
      if (!origin) return;
      element.style.top = `${box.bottom - origin.top}px`;
      element.style.left = `${box.left - origin.left}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(editor);
    // The floating editor moves as the table scrolls (its size stays).
    if (floating) window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', place, true);
    };
  }, [strip]);
}

/**
 * Under a cell editor whose rule lists the allowed values (as a spreadsheet's dropdown): one tap fills the cell.
 * Typing stays possible; buttons keep the focus in the editor (no blur saving half a value).
 */
export default function RuleOptions({ options, onPick }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useBelowEditor(ref);
  return (
    <div ref={ref} className="rule-options" role="listbox" aria-label="Allowed values">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="option"
          aria-selected={false}
          className="rule-option"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => { e.stopPropagation(); onPick(option); }}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
