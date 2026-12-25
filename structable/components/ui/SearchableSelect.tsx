'use client';

import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import ItemPicker, { type PickerItem } from '../ItemPicker';
import NodeLabel from '../NodeLabel';

/** A choice; one that is a node (a class) also has its look: its icons, then its name. */
type Choice<Value extends string> = { value: Value; label: string; node?: PickerItem['node'] };

/** One choice out of a list, as a `<select>` looks, opening the app's searchable picker (type to narrow, Enter takes the first). */
export default function SearchableSelect<Value extends string>({ label, value, options, onChange, placeholder = 'Choose…' }: {
  /** What is chosen, e.g. "Data type". */
  label: string;
  value: Value;
  options: readonly Choice<Value>[];
  onChange: (value: Value) => void;
  placeholder?: string;
}) {
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const items = useMemo(() => options.map((option) => ({ id: option.value, label: option.label, node: option.node })), [options]);

  const chosen = options.find((option) => option.value === value);
  const chosenLabel = chosen?.label ?? placeholder;

  const open = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setAnchor({ top: rect.bottom + 4, left: rect.left });
  };
  const close = () => {
    setAnchor(null);
    buttonRef.current?.focus();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="searchable-select"
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        aria-label={`${label}: ${chosenLabel}`}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          open();
        }}
      >
        {chosen?.node
          ? <span className="searchable-select-node"><NodeLabel title={chosen.label} richTitle={chosen.node.richLabel} badges={chosen.node.badges} /></span>
          : <span>{chosenLabel}</span>}
        <ChevronDown size={14} aria-hidden />
      </button>
      {/* Outside the dialog it is in: the dialog scrolls, and styles the inputs in it. */}
      {anchor && createPortal(
        <ItemPicker
          title={label}
          items={items}
          selectedIds={[value]}
          anchor={anchor}
          single
          required
          onConfirm={([chosen]) => { onChange(chosen as Value); close(); }}
          onClose={close}
        />,
        document.body,
      )}
    </>
  );
}
