'use client';

import { timeOfEdit, type CellConflict } from '../../services/cellConflict';
import { editorLabel, type HistoryEntry } from '../../services/history';

type Props = {
  conflicts: CellConflict[];
  /** What the cell is, in words ("Price of “Book”"). */
  cellName: (conflict: CellConflict) => string;
  /** A value as its cell would show it. */
  renderValue: (conflict: CellConflict, value: unknown) => React.ReactNode;
  /** The history read so far: says who made each edit. */
  entries: HistoryEntry[];
  onChoose: (conflict: CellConflict, value: unknown) => void;
};

/** Who made the edit a value comes from, and when. */
function origin(hlc: string, entries: HistoryEntry[]): string {
  const entry = hlc ? entries.find((candidate) => candidate.payload?.['hlc'] === hlc) : undefined;
  const when = timeOfEdit(hlc) ?? (entry ? new Date(entry.when) : undefined);
  return [entry ? editorLabel(entry) : undefined, when?.toLocaleString()].filter(Boolean).join(', ') || 'combined from the changes below';
}

/** Cells changed in two ways at once, each with its values: the one picked stays, the others remain in the history. */
export default function ConflictChooser({ conflicts, cellName, renderValue, entries, onChoose }: Props) {
  if (conflicts.length === 0) return null;
  return (
    <section className="conflict-chooser" aria-label="Values to choose from">
      {conflicts.map((conflict) => (
        <div key={`${conflict.rowId}:${conflict.columnId}`} className="conflict-cell">
          <h3 className="conflict-title">{cellName(conflict)}: which value is right?</h3>
          <ul>
            {conflict.options.map((option, index) => (
              <li key={`${option.hlc}:${index}`} className="conflict-option" data-shown={option.shown || undefined}>
                <span className="conflict-value">
                  {option.value === null || option.value === undefined || option.value === '' ? <em>empty</em> : renderValue(conflict, option.value)}
                </span>
                <span className="conflict-origin">{origin(option.hlc, entries)}{option.shown ? ' · in the cell now' : ''}</span>
                <button type="button" className="dialog-btn-secondary" onClick={() => onChoose(conflict, option.value)}>
                  {option.shown ? 'Keep this' : 'Use this'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
