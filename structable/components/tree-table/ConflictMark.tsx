'use client';

import { Split } from 'lucide-react';
import type { CellConflict } from '../../services/cellConflict';

/** Marks a cell changed on two devices at once; stays until someone chooses. Opens the choice. */
export default function ConflictMark({ conflict, column, onOpen }: { conflict: CellConflict; column: string; onOpen: () => void }) {
  const hint = `${column} was changed in ${conflict.options.length} ways at the same time. Click to choose which value to keep.`;
  return (
    <button
      type="button"
      className="cell-conflict-mark"
      title={hint}
      aria-label={hint}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onOpen(); }}
    >
      <Split size={12} aria-hidden />
      {conflict.options.length}
    </button>
  );
}
