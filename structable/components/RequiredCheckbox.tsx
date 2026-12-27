'use client';

/** An attribute's "Required" choice, alike in the dialogs that make and change columns. */
export default function RequiredCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="dialog-check-row">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Required
        <span className="dialog-hint"> — every node with it has a value: a node isn’t added without one, and it can’t be cleared; cells empty from before are marked</span>
      </span>
    </label>
  );
}
