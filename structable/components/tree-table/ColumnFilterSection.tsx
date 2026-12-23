'use client';

import { useState } from 'react';
import { FilterX, Square, SquareCheck, SquareMinus, type LucideIcon } from 'lucide-react';
import MenuIcon from '../MenuIcon';
import {
  colFilterParam, colFilterPlaceholder, colType, columnFilterParams, EMPTY_VALUE, filterValues, hasColumnFilter, noteFilterParam,
  withChoiceSwitched, YES_NO_CHOICES, type FilteredColumn, type Filters,
} from '../../utils/columnFilters';
import TypedFilter from './TypedFilter';

type Props = {
  column: FilteredColumn;
  filters: Filters;
  /** Sets one of the column's filters, or removes it (null). The rows follow at once, behind the open menu. */
  onFilter: (param: string, value: string | null) => void;
  /** Enter in a box: closes the menu. */
  onDone: () => void;
  /** The column's values can have notes. */
  takesNotes: boolean;
  /** Some of the rows shown have a note in this column: the box to search them is then in sight, not behind "More…". */
  hasNotes: boolean;
  /** Reference columns: opens the list of the nodes to choose from. */
  onChooseNodes?: (anchor: { top: number; left: number }) => void;
  /** Reference columns: the names of the nodes chosen. */
  chosenNodes?: string;
};

type PartProps = Pick<Props, 'filters' | 'onFilter' | 'onDone'> & { param: string };

/** As the cells show the same answers. */
const YES_NO_ICONS: Record<string, LucideIcon> = { true: SquareCheck, false: Square, [EMPTY_VALUE]: SquareMinus };

/** The answers to keep, each a switch of its own ("yes or not set"). */
function YesNoFilter({ param, filters, onFilter }: PartProps) {
  const kept = filterValues(filters[param]);
  return (
    <div className="menu-filter" role="group" aria-label="Keep the rows with" data-search-name="Filter" data-keywords="keep rows yes no not set checked empty">
      {YES_NO_CHOICES.map(({ value, label }) => {
        const Icon = YES_NO_ICONS[value];
        return (
          <button
            key={value}
            type="button"
            role="menuitemcheckbox"
            aria-checked={kept.includes(value)}
            className="menu-filter-choice"
            onClick={(e) => { e.stopPropagation(); onFilter(param, withChoiceSwitched(filters[param], value, YES_NO_CHOICES)); }}
          >
            <Icon size={14} aria-hidden />{label}
          </button>
        );
      })}
    </div>
  );
}

function NodesFilter({ onChooseNodes, chosenNodes }: Pick<Props, 'onChooseNodes' | 'chosenNodes'>) {
  return (
    <div className="menu-filter" data-search-name="Filter" data-keywords="keep rows refer nodes choose">
      <button
        type="button"
        className="menu-filter-choose"
        title="Keep only rows that refer to the nodes you choose"
        onClick={(e) => {
          e.stopPropagation();
          const { bottom, left } = e.currentTarget.getBoundingClientRect();
          onChooseNodes?.({ top: bottom + 4, left });
        }}
      >
        {chosenNodes || 'Choose…'}
      </button>
    </div>
  );
}

function ValueFilter({ column, param, filters, onFilter, onDone }: PartProps & { column: FilteredColumn }) {
  return (
    <div className="menu-filter" data-search-name="Filter" data-keywords="keep rows matching contains value">
      <TypedFilter
        value={filters[param] ?? ''}
        onFilter={(value) => onFilter(param, value)}
        onDone={onDone}
        type={colType(column) === 'numeric' ? 'number' : 'text'}
        live={colType(column) !== 'categorical'}
        placeholder={colFilterPlaceholder(column)}
        label="Filter"
      />
    </div>
  );
}

/**
 * The filters of a column in its menu: on its values, in the way that suits their type, and on the words of the notes
 * kept with them ("yes — the docs say so"); together they keep the rows where both hold. A fragment, as the menu's
 * own search goes through the menu's direct children (MenuFilter.tsx).
 */
export default function ColumnFilterSection({ column, filters, onFilter, onDone, takesNotes, hasNotes, onChooseNodes, chosenNodes }: Props) {
  const param = colFilterParam(column);
  const noteParam = noteFilterParam(column.id);
  // As it was when the menu opened: the rows change while filtering, and the box in use must not go away.
  const [notesInSight] = useState(hasNotes || colType(column) === 'boolean' || Boolean(filters[noteParam]));
  const part = { filters, onFilter, onDone };
  return (
    <>
      <div className="menu-divider" />
      <div className="menu-section-label">Filter</div>
      {param && colType(column) === 'boolean' && <YesNoFilter param={param} {...part} />}
      {param && colType(column) === 'reference' && <NodesFilter onChooseNodes={onChooseNodes} chosenNodes={chosenNodes} />}
      {param && colType(column) !== 'boolean' && colType(column) !== 'reference' && <ValueFilter column={column} param={param} {...part} />}
      {takesNotes && (
        <div
          className="menu-filter"
          data-rare={notesInSight ? undefined : 'true'}
          data-search-name="Note contains"
          data-keywords="filter keep rows notes words text"
        >
          <TypedFilter
            value={filters[noteParam] ?? ''}
            onFilter={(value) => onFilter(noteParam, value)}
            onDone={onDone}
            placeholder="Note contains…"
            label="Note contains"
          />
        </div>
      )}
      {hasColumnFilter(column, filters) && (
        <button
          type="button"
          className="menu-clear-filter"
          onClick={(e) => { e.stopPropagation(); columnFilterParams(column).forEach((each) => onFilter(each, null)); }}
        >
          <MenuIcon icon={FilterX} />Clear filter
        </button>
      )}
    </>
  );
}
