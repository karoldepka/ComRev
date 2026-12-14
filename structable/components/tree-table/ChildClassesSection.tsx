'use client';

import { useState } from 'react';
import { actionMatches } from '../MenuFilter';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import type { RowClass } from '../../types/table';

/** Lists this short show every class at once; longer ones get a search box. */
const SHORT_LIST = 5;

type Choice = {
  childClassIds: string[];
  toggle: (classId: string) => void;
  makeDefault: (classId: string) => void;
};

/**
 * Which classes a view's sub-items may be (e.g. Tasks under a Milestone), and which one a new sub-item gets
 * (the first of the list, chosen with its "new" switch).
 */
export default function ChildClassesSection({ classes, childClassIds, onChange }: {
  classes: RowClass[];
  childClassIds: string[];
  onChange: (classIds: string[] | null) => void;
}) {
  const [query, setQuery] = useState('');
  const choice: Choice = {
    childClassIds,
    toggle: (classId) => onChange(childClassIds.includes(classId)
      ? childClassIds.filter((id) => id !== classId)
      : [...childClassIds, classId]),
    makeDefault: (classId) => onChange([classId, ...childClassIds.filter((id) => id !== classId)]),
  };
  const shown = [...classes]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((cls) => actionMatches(cls.name, query));
  const defaultName = classes.find((cls) => cls.id === childClassIds[0])?.name;
  return (
    <div className="view-settings-section">
      <span className="view-settings-heading">Sub-items may be</span>
      {classes.length > SHORT_LIST ? (
        <SearchFilterPopup
          query={query}
          onQueryChange={setQuery}
          placeholder="Find a class"
          label="Find a class allowed for sub-items"
          items={shown}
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
        <ul className="view-settings-classes" aria-label="Classes allowed for sub-items">
          {shown.map((cls) => <li key={cls.id}><ChildClassOption cls={cls} choice={choice} /></li>)}
        </ul>
      )}
      <span className="view-settings-hint">
        {defaultName ? `A new sub-item is a ${defaultName} (change it with “new”). ` : 'A new sub-item gets no class. '}
        Sub-items without a class always show.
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
        <span className="row-class-chip" style={{ background: cls.color ?? undefined }}>{cls.name}</span>
      </label>
      {allowed && (
        <label className="view-settings-class-default" title={`New sub-items are ${cls.name} items`}>
          <input
            type="radio"
            name="new-sub-item-class"
            checked={isDefault}
            onChange={() => choice.makeDefault(cls.id)}
            aria-label={`New sub-items are ${cls.name} items`}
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
