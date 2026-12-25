'use client';

import { Fragment } from 'react';
import { Funnel } from 'lucide-react';
import type { LeftOutAnswer } from '../../services/leftOutRows';
import type { DataRow } from '../../types/table';
import type { ActiveFilter } from './FilterChips';

type Props = {
  /** null: no filters, or not known yet. */
  answer: LeftOutAnswer | null;
  /** The filters of `answer` in words. */
  filters: ActiveFilter[];
  rowName: (row: DataRow) => string;
  onShowAll: () => void;
  colSpan: number;
};

/** "the filter A" / "the filters A, B and C". */
function FilterNames({ filters }: { filters: ActiveFilter[] }) {
  return (
    <>
      the {filters.length === 1 ? 'filter' : 'filters'}{' '}
      {filters.map(({ key, label }, index) => (
        <Fragment key={key}>
          {index > 0 && (index === filters.length - 1 ? ' and ' : ', ')}
          <strong>{label}</strong>
        </Fragment>
      ))}
    </>
  );
}

/**
 * The line under the last row of a filtered view: how many rows its filters leave out, and the way back to all of
 * them. Few rows on screen must never look like the others were lost; nor a link to a left-out row like a dead one.
 */
export default function LeftOutRows({ answer, filters, rowName, onShowAll, colSpan }: Props) {
  if (answer === null || filters.length === 0) return null;
  const { keptCount } = answer;
  const known = answer.leftOut === 'unknown' ? null : answer.leftOut;
  const count = known ? known.rowCount - keptCount : null;
  if (count !== null && count <= 0) return null;
  const linkedName = known?.linkedRow && rowName(known.linkedRow);
  return (
    <tr className="left-out-tr">
      <td className="left-out-td" colSpan={colSpan}>
        <div className="left-out-rows" role="status">
          <span>
            <Funnel size={14} aria-hidden />
            {known && count !== null ? (
              <>
                {keptCount === 0 ? `All ${known.rowCount.toLocaleString()}` : `${count.toLocaleString()} of ${known.rowCount.toLocaleString()}`} rows{' '}
                {count === 1 ? 'is' : 'are'} left out by <FilterNames filters={filters} />
                {linkedName && <>{count === 1 ? ': ' : ', among them '}<strong>{linkedName}</strong>, which the link points to</>}
              </>
            ) : (
              <>Only the rows that match <FilterNames filters={filters} /> are shown</>
            )}.
          </span>
          <button type="button" onClick={onShowAll}>
            {known ? `Show all ${known.rowCount.toLocaleString()} rows` : 'Show all rows'}
          </button>
        </div>
      </td>
    </tr>
  );
}
