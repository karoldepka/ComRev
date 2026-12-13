'use client';

import { ChevronRight, Home } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { DataRow } from '../../types/table';
import ClassBadgeIcon from './ClassBadgeIcon';
import type { ClassBadge } from './classBadges';
import { rowTitle, rowTitleValue } from './search';
import { SHORTCUT_HINTS } from './outliner';
import RichText, { hasRichTextMarkup } from '../RichText';

type Props = {
  /** Zoomed in: top-down path to the zoomed node (last = the node shown; empty while it loads). */
  zoomPath: DataRow[] | null;
  /** Top-down path, inside the view, to the selected node (last = that node); empty when none is selected. */
  selectedPath: DataRow[];
  /** A node's class icons (shown before its name, as on every link to an item). */
  badgesOf: (row: DataRow) => ClassBadge[];
  /** Zooms to a node (null: the whole table). */
  onNavigate: (rowId: string | null) => void;
};

/** Class icons shown before a crumb's name (as ItemLink shows). */
const MAX_BADGES = 2;

const rowIdOf = (row: DataRow) => String(row['id'] ?? '');

function Crumb({ row, className, badges, current, onNavigate }: {
  row: DataRow;
  className: string;
  badges: ClassBadge[];
  current?: 'page' | 'location';
  onNavigate?: (rowId: string) => void;
}) {
  const titleValue = rowTitleValue(row);
  const title = rowTitle(row) || 'Untitled';
  const titleNode = typeof titleValue === 'string' ? <RichText text={titleValue} interactive={false} /> : title;
  const tooltip = typeof titleValue === 'string' && hasRichTextMarkup(titleValue)
    ? 'Zoom into this item'
    : `Zoom into “${title}”`;
  const label = (
    <>
      {badges.slice(0, MAX_BADGES).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
      <span className="item-link-title">{titleNode}</span>
    </>
  );
  return (
    <span className="node-breadcrumb-step">
      <ChevronRight size={14} aria-hidden className="node-breadcrumb-separator" />
      {onNavigate ? (
        <button type="button" className={className} aria-current={current} title={tooltip} onClick={() => onNavigate(rowIdOf(row))}>
          {label}
        </button>
      ) : (
        <span className={className} aria-current={current}>{label}</span>
      )}
    </span>
  );
}

/**
 * Where you are: virtual root (whole table) › ancestors › zoomed node (the page title) › the path to the
 * selected node (it last, highlighted). Always shown, so the table never jumps; every crumb zooms to its node.
 */
export default function NodeBreadcrumb({ zoomPath, selectedPath, badgesOf, onNavigate }: Props) {
  const navRef = useRef<HTMLElement>(null);
  const zoomed = zoomPath?.[zoomPath.length - 1];
  const selected = selectedPath[selectedPath.length - 1];

  // A long path scrolls sideways: keep its end (the selected node) in sight.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (nav) nav.scrollLeft = nav.scrollWidth;
  }, [zoomPath, selectedPath]);

  return (
    <nav ref={navRef} className="node-breadcrumb" aria-label="Path to the selected node">
      <button
        type="button"
        className="node-breadcrumb-item"
        title={`Whole table (${SHORTCUT_HINTS.zoomOut} steps out)`}
        aria-label="Whole table"
        onClick={() => onNavigate(null)}
      >
        <Home size={16} />
      </button>
      {zoomPath?.length === 0 && (
        <span className="node-breadcrumb-step">
          <ChevronRight size={14} aria-hidden className="node-breadcrumb-separator" />
          <span className="node-breadcrumb-current node-breadcrumb-loading" aria-current="page">Loading…</span>
        </span>
      )}
      {zoomPath?.map((row) => (row === zoomed
        ? <Crumb key={rowIdOf(row)} row={row} badges={badgesOf(row)} className="node-breadcrumb-current" current="page" />
        : <Crumb key={rowIdOf(row)} row={row} badges={badgesOf(row)} className="node-breadcrumb-item" onNavigate={onNavigate} />))}
      {selectedPath.map((row) => (
        <Crumb
          key={`selected/${rowIdOf(row)}`}
          row={row}
          badges={badgesOf(row)}
          className={row === selected ? 'node-breadcrumb-item node-breadcrumb-selected' : 'node-breadcrumb-item'}
          current={row === selected ? 'location' : undefined}
          onNavigate={onNavigate}
        />
      ))}
    </nav>
  );
}
