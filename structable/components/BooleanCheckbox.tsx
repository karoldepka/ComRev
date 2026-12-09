'use client';

import { useEffect, useRef } from 'react';

type Props = {
  value: unknown;
  /** Three states: a value that is neither true nor false shows as "not set" (the checkbox's dash). */
  triState: boolean;
  label: string;
  disabled: boolean;
  /** Called on a click; the caller works out the next value (see nextBooleanValue). */
  onChange: () => void;
};

/** A yes / no cell's checkbox; for three-state columns "not set" shows as a dash (indeterminate). */
export default function BooleanCheckbox({ value, triState, label, disabled, onChange }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const notSet = triState && value !== true && value !== false;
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
      title={triState ? 'Click: not set → yes → no → not set' : undefined}
      onClick={(e) => e.stopPropagation()}
      onChange={onChange}
    />
  );
}
