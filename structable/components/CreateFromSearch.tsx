'use client';

import { Plus } from 'lucide-react';

export type ClassChoice = { id: string; label: string };

type Props = {
  /** What was typed in the search: the new item's name. */
  name: string;
  /** Classes the new item can have, the default first. */
  classChoices: ClassChoice[];
  chosen: ClassChoice;
  onChoose: (classId: string) => void;
  onCreate: () => void;
};

/** "+ New Person “Anna”" under a picker's results: makes what was searched for and not found. */
export default function CreateFromSearch({ name, classChoices, chosen, onChoose, onCreate }: Props) {
  const trimmed = name.trim();
  return (
    <div className="item-picker-create">
      <button type="button" className="item-picker-create-button" disabled={!trimmed} onClick={onCreate}>
        <Plus size={14} aria-hidden />
        <span>{trimmed ? `New ${chosen.label} “${trimmed}”` : `New ${chosen.label}: type its name above`}</span>
      </button>
      {classChoices.length > 1 && (
        <select aria-label="Class of the new item" value={chosen.id} onChange={(event) => onChoose(event.target.value)}>
          {classChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select>
      )}
    </div>
  );
}
