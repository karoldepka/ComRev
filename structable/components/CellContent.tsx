'use client';

import type { DataRow } from '../types/table';
import { formatCell } from '../utils/formatting';
import { formattedNumber, type NumberFormat } from '../services/viewFormats';
import { rowVal } from '../utils/rowVal';
import RatingStars, { isRatingColumnType, ratingMaxOf } from './RatingStars';
import RichText from './RichText';
import NodeLabel, { nodeTooltip } from './NodeLabel';
import type { ClassBadge } from './tree-table/classBadges';

const PINNED_COL = 'name';

type Props = {
  row: DataRow;
  colId: string;
  sourcePath?: string[] | null;
  types?: string[];
  formatNumericStrings?: boolean;
  /** How the view shows the column's numbers (services/viewFormats.ts); other values are shown as they are. */
  numberFormat?: NumberFormat;
  compiledExpr?: (row: DataRow) => unknown;
  hasNote?: boolean;
  hasComment?: boolean;
  /** Reference columns: the nodes the cell points to (null = empty cell). Undefined for other columns. */
  referenceNodes?: ReferenceNode[] | null;
};

/** A node a reference cell points to, shown as everywhere else: its class icons, then its name. */
export type ReferenceNode = { id: string; title: string; richTitle?: string; badges: ClassBadge[] };

function ReferenceChips({ nodes }: { nodes: ReferenceNode[] }) {
  return nodes.map((node) => (
    <span key={node.id} className="reference-chip" title={nodeTooltip(node.title, node.badges)}>
      <NodeLabel title={node.title} richTitle={node.richTitle} badges={node.badges} />
    </span>
  ));
}

function BooleanCell({ value }: { value: boolean }) {
  return (
    <span className="table-checkbox-cell" title={value ? 'Checked' : 'Unchecked'}>
      <input
        type="checkbox"
        checked={value}
        readOnly
        tabIndex={-1}
        aria-label={value ? 'Checked' : 'Unchecked'}
      />
    </span>
  );
}

function renderCellValue(value: unknown, formatNumericStrings?: boolean, numberFormat?: NumberFormat): React.ReactNode {
  if (typeof value === 'boolean') return <BooleanCell value={value} />;
  const formatted = formattedNumber(value, numberFormat);
  if (formatted !== undefined) return formatted;
  if (typeof value === 'string') return <RichText text={value} formatNumericStrings={formatNumericStrings} />;
  return formatCell(value, { formatNumericStrings });
}

/** A formula's cell without a value: #ERR, and why on hover. */
function formulaErrorContent(error: unknown): React.ReactNode {
  const why = error instanceof Error ? error.message : String(error);
  return <span className="cell-error" title={`The formula has no value here: ${why}`}>#ERR</span>;
}

export default function CellContent({ row, colId, sourcePath, types, formatNumericStrings, numberFormat, compiledExpr, hasNote, hasComment, referenceNodes }: Props) {
  let content: React.ReactNode;

  if (referenceNodes !== undefined) {
    content = referenceNodes === null ? '' : <ReferenceChips nodes={referenceNodes} />;
  } else if (isRatingColumnType(types)) {
    try {
      const value = compiledExpr ? compiledExpr(row) : rowVal(row, colId, sourcePath);
      content = <RatingStars value={value} max={ratingMaxOf(types)} readOnly />;
    } catch (error) {
      content = formulaErrorContent(error);
    }
  } else if (colId === PINNED_COL) {
    content = (
      <a
        href={`https://github.com/${String(rowVal(row, colId, sourcePath))}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        {String(rowVal(row, colId, sourcePath) ?? '-')}
      </a>
    );
  } else if (compiledExpr) {
    try {
      const v = compiledExpr(row);
      content = renderCellValue(v, formatNumericStrings, numberFormat);
    } catch (error) {
      content = formulaErrorContent(error);
    }
  } else {
    content = renderCellValue(rowVal(row, colId, sourcePath), formatNumericStrings, numberFormat);
  }

  return (
    <>
      {content}
      {(hasNote || hasComment) && (
        <span
          className="cell-dot"
          title={[hasNote && 'Note', hasComment && 'Comment'].filter(Boolean).join(' · ')}
        />
      )}
    </>
  );
}
