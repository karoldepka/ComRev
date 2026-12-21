'use client';

/** An attribute's "Required" choice, alike in the dialogs that make and change columns. */
export default function RequiredCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="dialog-check-row">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Required
        <span className="dialog-hint"> — every node with it should have a value: empty cells are marked, and adding a node asks for it</span>
      </span>
    </label>
  );
}
