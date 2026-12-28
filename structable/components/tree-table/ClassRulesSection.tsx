'use client';

import { useState } from 'react';
import { PARENTS_FIELD, SUB_ITEMS_FIELD, type NestingField } from '../../services/nesting';
import type { DataRow, RowClass } from '../../types/table';
import ChildClassesSection from './ChildClassesSection';
import { allowedIn, listed } from './nesting';

/** One of a table's own classes, with its row. */
type OwnClass = { id: string; name: string; row: DataRow };

type Props = {
  classes: RowClass[];
  ownClasses: OwnClass[];
  onChange: (classId: string, field: NestingField, classIds: string[]) => void;
};

/** What may be under the items of each of this table's classes, and under what they may be: rules of the class, in every table. */
export default function ClassRulesSection({ ownClasses, ...props }: Props) {
  return ownClasses.map((ownClass) => <RulesOfClass key={ownClass.id} ownClass={ownClass} {...props} />);
}

function RulesOfClass({ ownClass: { id, name, row }, classes, onChange }: Omit<Props, 'ownClasses'> & { ownClass: OwnClass }) {
  const [open, setOpen] = useState(() => allowedIn(row, SUB_ITEMS_FIELD).length + allowedIn(row, PARENTS_FIELD).length > 0);
  /** Named under the list too: in a long one the ticked classes may be out of sight. */
  const ticked = (field: NestingField) => listed(classes.filter((cls) => allowedIn(row, field).includes(cls.id)).map((cls) => cls.name), 'or');
  const list = (field: NestingField, heading: string, listLabel: string, whenNone: string) => (
    <ChildClassesSection
      classes={classes}
      childClassIds={allowedIn(row, field)}
      onChange={(classIds) => onChange(id, field, classIds ?? [])}
      heading={heading}
      listLabel={listLabel}
      hint={() => (ticked(field) ? `Only ${ticked(field)} (or a subclass), in every table.` : whenNone)}
      picksNew={false}
    />
  );
  return (
    <details className="view-settings-section" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="view-settings-heading">Rules of the class {name}</summary>
      {open && list(SUB_ITEMS_FIELD, `Under ${name} items there may only be`, `Classes allowed under ${name} items`, 'None ticked: anything may be under them.')}
      {open && list(PARENTS_FIELD, `${name} items may only be under`, `Classes ${name} items may be under`, 'None ticked: they may be under anything.')}
    </details>
  );
}
