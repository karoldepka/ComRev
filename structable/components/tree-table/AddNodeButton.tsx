'use client';

import { Plus } from 'lucide-react';

type Props = {
  onClick: () => void;
  /** Where the node goes by default (shown in the tooltip), e.g. the zoomed node's name or "top level". */
  targetLabel: string;
};

/** Always-visible "add node" button (floats bottom-right; above the outliner toolbar on touch screens). */
export default function AddNodeButton({ onClick, targetLabel }: Props) {
  return (
    <button
      type="button"
      className="add-node-button"
      aria-label={`Add node under ${targetLabel}`}
      title={`Add node under ${targetLabel}`}
      onClick={onClick}
    >
      <Plus size={24} aria-hidden />
    </button>
  );
}
