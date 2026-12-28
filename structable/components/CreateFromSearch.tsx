'use client';

import { Plus } from 'lucide-react';
import SearchableSelect from './ui/SearchableSelect';
import type { ClassBadge } from './tree-table/classBadges';
import { listed } from './tree-table/nesting';
import { tablePath } from '../services/nodeAddress';

/** A class the new item can have: shown with its icon, as classes are everywhere. */
export type ClassChoice = { id: string; label: string; badges?: ClassBadge[] };

type Props = {
  /** What was typed in the search: the new item's name. */
  name: string;
  /** Classes the new item can have, the default first. */
  classChoices: ClassChoice[];
  chosen: ClassChoice;
  onChoose: (classId: string) => void;
  onCreate: () => void;
  /** What an item of the chosen class must have besides its name: with any, it is made in its table, where it is asked for. */
  required?: readonly string[];
};

/** "+ New Person “Anna”" under a picker's results: makes what was searched for and not found. */
export default function CreateFromSearch({ name, classChoices, chosen, onChoose, onCreate, required = [] }: Props) {
  const trimmed = name.trim();
  return (
    <div className="item-picker-create">
      {required.length > 0 ? (
        <p className="item-picker-create-why" role="status">
          A new {chosen.label} must have {listed(required, 'and')}:{' '}
          <a href={tablePath(chosen.id)} target="_blank" rel="noreferrer">add it in its table</a>.
        </p>
      ) : (
        <button type="button" className="item-picker-create-button" disabled={!trimmed} onClick={onCreate}>
          <Plus size={14} aria-hidden />
          <span>{trimmed ? `New ${chosen.label} “${trimmed}”` : `New ${chosen.label}: type its name above`}</span>
        </button>
      )}
      {classChoices.length > 1 && (
        <SearchableSelect
          label="Class of the new item"
          value={chosen.id}
          options={classChoices.map((choice) => ({ value: choice.id, label: choice.label, node: choice.badges && { badges: choice.badges } }))}
          onChange={onChoose}
        />
      )}
    </div>
  );
}
