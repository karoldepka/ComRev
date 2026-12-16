'use client';

import { Plus } from 'lucide-react';
import { SHORTCUT_HINTS } from './outliner';
import { useNewItemShortcut } from './useNewItemShortcut';

type Props = {
  onClick: () => void;
  /** What a click adds and where (the tooltip), e.g. "Add node under Projects" or "Add column". */
  label: string;
};

/** Always-visible "add" button for the table's rows (floats bottom-right; above the outliner toolbar on touch screens). */
export default function AddNodeButton({ onClick, label }: Props) {
  useNewItemShortcut(onClick);
  return (
    <button
      type="button"
      className="add-node-button"
      aria-label={label}
      title={`${label} (${SHORTCUT_HINTS.newItem})`}
      onClick={onClick}
    >
      <Plus size={24} aria-hidden />
    </button>
  );
}
