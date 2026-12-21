'use client';

import { useEffect, useRef } from 'react';

type Props = {
  value: unknown;
  /** Three-state column: toggling cycles back to "not set" too (otherwise only Backspace clears a cell). */
  triState: boolean;
  label: string;
  /** Why it can't be changed (shown on hover); null: it can. */
  lockedReason: string | null;
};

/**
 * A yes / no cell's checkbox. A cell nobody has answered yet is "not set" (the checkbox's dash), never a "no":
 * what is still to be decided stays visible in a workflow. A click (a tap) only selects the cell: a double-click (a
 * double tap) or Enter toggles it (the table does), so a stray press, a phone's especially, never changes an answer.
 */
export default function BooleanCheckbox({ value, triState, label, lockedReason }: Props) {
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
      disabled={lockedReason !== null}
      aria-checked={notSet ? 'mixed' : value === true}
      aria-label={`${label}: ${notSet ? 'not set' : value === true ? 'yes' : 'no'}`}
      readOnly
      tabIndex={-1}
      title={lockedReason ?? (triState
        ? 'Double-click or Enter: not set → yes → no → not set'
        : notSet ? 'Not set yet. Double-click or Enter: yes, then yes ↔ no (Backspace: not set)' : 'Double-click or Enter: yes ↔ no')}
      // Not toggled by a single press: the click goes on to the cell, which it selects.
      onClick={(e) => e.preventDefault()}
    />
  );
}
