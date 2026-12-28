'use client';

import { useId, useState } from 'react';
import { named, searchList } from '../../utils/listSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import type { RowClass } from '../../types/table';
import { coloredStyle } from '../../services/themeColors';

/** Lists this short show every class at once; longer ones get a search box. */
const SHORT_LIST = 5;

type Choice = {
  /** Groups the "new" switches of one list (a dialog may hold two). */
  group: string;
  /** What the "new" switch says, for a class name: "New sub-items are Task items". */
  newLabel: (className: string) => string;
  childClassIds: string[];
  toggle: (classId: string) => void;
  makeDefault: (classId: string) => void;
  picksNew: boolean;
};

/**
 * Which classes a view's sub-items may be (e.g. Tasks under a Milestone), and which one a new sub-item gets
 * (the first of the list, chosen with its "new" switch). With `heading` and `hint`, the same choice for other
 * items (a new table's items).
 */
export default function ChildClassesSection({
  classes, childClassIds, onChange, heading = 'Sub-items may be', listLabel = 'Classes allowed for sub-items', hint, newLabel, picksNew = true,
}: {
  classes: RowClass[];
  childClassIds: string[];
  onChange: (classIds: string[] | null) => void;
  heading?: string;
  listLabel?: string;
  /** Under the list, for the class new items get (undefined: none ticked). */
  hint?: (defaultName: string | undefined) => string;
  newLabel?: (className: string) => string;
  /** Whether the class new items get is chosen here too. */
  picksNew?: boolean;
}) {
  const [query, setQuery] = useState('');
  const choice: Choice = {
    group: useId(),
    newLabel: newLabel ?? ((className) => `New sub-items are ${className} items`),
    childClassIds,
    toggle: (classId) => onChange(childClassIds.includes(classId)
      ? childClassIds.filter((id) => id !== classId)
      : [...childClassIds, classId]),
    makeDefault: (classId) => onChange([classId, ...childClassIds.filter((id) => id !== classId)]),
    picksNew,
  };
  const byName = [...classes].sort((a, b) => a.name.localeCompare(b.name));
  const { items: shown, closest } = searchList(byName, query, (cls) => named(cls.name));
  const defaultName = classes.find((cls) => cls.id === childClassIds[0])?.name;
  return (
    <div className="view-settings-section">
      <span className="view-settings-heading">{heading}</span>
      {classes.length > SHORT_LIST ? (
        <SearchFilterPopup
          query={query}
          onQueryChange={setQuery}
          placeholder="Find a class"
          label={`Find a class (${listLabel})`}
          items={shown}
          closest={closest}
          itemKey={(cls) => cls.id}
          ItemComponent={ChildClassFilterItem}
          context={choice}
          onSelect={(cls) => choice.toggle(cls.id)}
          selectable={false}
          activateOnClick={false}
          listClassName="view-settings-classes"
          emptyContent={<span className="view-settings-hint">No class matches “{query}”.</span>}
        />
      ) : (
        <ul className="view-settings-classes" aria-label={listLabel}>
          {shown.map((cls) => <li key={cls.id}><ChildClassOption cls={cls} choice={choice} /></li>)}
        </ul>
      )}
      <span className="view-settings-hint">
        {hint ? hint(defaultName) : `${defaultName ? `A new sub-item is a ${defaultName} (change it with “new”). ` : 'A new sub-item gets no class. '}Sub-items without a class always show.`}
      </span>
    </div>
  );
}

function ChildClassOption({ cls, choice }: { cls: RowClass; choice: Choice }) {
  const allowed = choice.childClassIds.includes(cls.id);
  const isDefault = choice.childClassIds[0] === cls.id;
  return (
    <div className="view-settings-class-option">
      <label className="view-settings-class">
        <input type="checkbox" checked={allowed} onChange={() => choice.toggle(cls.id)} />
        <span className="row-class-chip" style={coloredStyle(cls.color)}>{cls.name}</span>
      </label>
      {allowed && choice.picksNew && (
        <label className="view-settings-class-default" title={choice.newLabel(cls.name)}>
          <input
            type="radio"
            name={choice.group}
            checked={isDefault}
            onChange={() => choice.makeDefault(cls.id)}
            aria-label={choice.newLabel(cls.name)}
          />
          <span>new</span>
        </label>
      )}
    </div>
  );
}

function ChildClassFilterItem({ item, context }: SearchFilterItemProps<RowClass, Choice>) {
  return <ChildClassOption cls={item} choice={context} />;
}
