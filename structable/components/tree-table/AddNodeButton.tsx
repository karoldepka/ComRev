'use client';

import { Plus } from 'lucide-react';

type Props = {
  onClick: () => void;
  /** What a click adds and where (the tooltip), e.g. "Add node under Projects" or "Add column". */
  label: string;
};

/** Always-visible "add" button for the table's rows (floats bottom-right; above the outliner toolbar on touch screens). */
export default function AddNodeButton({ onClick, label }: Props) {
  return (
    <button
      type="button"
      className="add-node-button"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Plus size={24} aria-hidden />
    </button>
  );
}
