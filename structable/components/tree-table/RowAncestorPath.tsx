'use client';

import { Fragment } from 'react';
import { ChevronRight } from 'lucide-react';
import type { DataRow } from '../../types/table';
import type { ClassBadge } from './classBadges';
import ItemLink from '../ItemLink';
import { rowRichTitle, rowTitle } from './search';

/** Ancestors shown in full; the ones above them fold into "…" (named in its tooltip). */
const MAX_SHOWN = 3;

const rowIdOf = (row: DataRow) => String(row['id'] ?? '');

/**
 * Where a node shown without its parents sits (a search or filter match, a child whose parent is on another
 * page): its ancestors, top-down, as links (each zooms to its node), in a small line above its name.
 */
export default function RowAncestorPath({ tableId, path, badgesOf, maxShown = MAX_SHOWN, className, onNavigate }: {
  tableId: string;
  path: DataRow[];
  badgesOf: (row: DataRow) => ClassBadge[];
  maxShown?: number;
  className?: string;
  /** Called when a link is followed (e.g. to close the slideshow it is in). */
  onNavigate?: () => void;
}) {
  const folded = path.slice(0, Math.max(0, path.length - maxShown));
  const shown = path.slice(folded.length);
  // Following a link must not also select or edit the cell.
  const keepInPath = (event: React.MouseEvent) => event.stopPropagation();
  return (
    <span className={['row-ancestor-path', className].filter(Boolean).join(' ')} onClick={keepInPath} onDoubleClick={keepInPath}>
      {folded.length > 0 && (
        <span className="row-ancestor-folded" title={folded.map(rowTitle).join(' › ')}>…</span>
      )}
      {shown.map((row, index) => (
        <Fragment key={rowIdOf(row)}>
          {(index > 0 || folded.length > 0) && <ChevronRight size={11} aria-hidden className="row-ancestor-separator" />}
          <ItemLink
            tableId={tableId}
            rowId={rowIdOf(row)}
            title={rowTitle(row)}
            richTitle={rowRichTitle(row)}
            badges={badgesOf(row)}
            className="row-ancestor-link"
            onNavigate={onNavigate}
          />
        </Fragment>
      ))}
    </span>
  );
}
