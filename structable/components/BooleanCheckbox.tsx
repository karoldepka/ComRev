'use client';

import { useEffect, useRef } from 'react';

type Props = {
  value: unknown;
  /** Three-state column: clicks cycle back to "not set" too (otherwise only Backspace clears a cell). */
  triState: boolean;
  label: string;
  disabled: boolean;
  /** Called on a click; the caller works out the next value (see nextBooleanValue). */
  onChange: () => void;
};

/**
 * A yes / no cell's checkbox. A cell nobody has answered yet is "not set" (the checkbox's dash), never a "no":
 * what is still to be decided stays visible in a workflow.
 */
export default function BooleanCheckbox({ value, triState, label, disabled, onChange }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const notSet = value !== true && value !== false;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = notSet;
  }, [notSet]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={value === true}
      disabled={disabled}
      aria-checked={notSet ? 'mixed' : value === true}
      aria-label={`${label}: ${notSet ? 'not set' : value === true ? 'yes' : 'no'}`}
      title={triState ? 'Click: not set → yes → no → not set' : notSet ? 'Not set yet. Click: yes, then yes ↔ no (Backspace: not set)' : undefined}
      onClick={(e) => e.stopPropagation()}
      onChange={onChange}
    />
  );
}
