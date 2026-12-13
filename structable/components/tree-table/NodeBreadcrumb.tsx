'use client';

import { ChevronRight, Home } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { DataRow } from '../../types/table';
import type { ClassBadge } from './classBadges';
import { rowRichTitle, rowTitle } from './search';
import { SHORTCUT_HINTS } from './outliner';
import { hasRichTextMarkup } from '../RichText';
import NodeLabel, { MAX_BADGES } from '../NodeLabel';
import ClassBadgeIcon from './ClassBadgeIcon';

type Props = {
  /** Zoomed in: top-down path to the zoomed node (last = the node shown; empty while it loads). */
  zoomPath: DataRow[] | null;
  /** Top-down path, inside the view, to the selected node (last = that node); empty when none is selected. */
  selectedPath: DataRow[];
  /** A node's class icons (shown before its name, as on every link to an item). */
  badgesOf: (row: DataRow) => ClassBadge[];
  /** Zooms to a node (null: the whole table). */
  onNavigate: (rowId: string | null) => void;
  /** Opens a node's menu under its class icons (as pressing them in the table does). */
  onNodeMenu?: (rowId: string, rect: DOMRect) => void;
};

const rowIdOf = (row: DataRow) => String(row['id'] ?? '');

function Crumb({ row, className, badges, current, onNavigate, onNodeMenu }: {
  row: DataRow;
  className: string;
  badges: ClassBadge[];
  current?: 'page' | 'location';
  onNavigate?: (rowId: string) => void;
  onNodeMenu?: (rowId: string, rect: DOMRect) => void;
}) {
  const richTitle = rowRichTitle(row);
  const title = rowTitle(row);
  const tooltip = richTitle && hasRichTextMarkup(richTitle) ? 'Zoom into this item' : `Zoom into “${title}”`;
  // The class icons open the node's menu (as in the table); the name zooms.
  const menuButton = onNodeMenu && badges.length > 0;
  const label = <NodeLabel title={title} richTitle={richTitle} badges={menuButton ? [] : badges} />;
  return (
    <span className="node-breadcrumb-step">
      <ChevronRight size={14} aria-hidden className="node-breadcrumb-separator" />
      {menuButton && (
        <button
          type="button"
          className="node-breadcrumb-classes"
          title={`${badges.map((badge) => badge.name).join(', ')}. Actions on “${title}”`}
          aria-label={`Actions on “${title}”`}
          onClick={(event) => onNodeMenu(rowIdOf(row), event.currentTarget.getBoundingClientRect())}
        >
          {badges.slice(0, MAX_BADGES).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
        </button>
      )}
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
export default function NodeBreadcrumb({ zoomPath, selectedPath, badgesOf, onNavigate, onNodeMenu }: Props) {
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
        ? <Crumb key={rowIdOf(row)} row={row} badges={badgesOf(row)} className="node-breadcrumb-current" current="page" onNodeMenu={onNodeMenu} />
        : <Crumb key={rowIdOf(row)} row={row} badges={badgesOf(row)} className="node-breadcrumb-item" onNavigate={onNavigate} onNodeMenu={onNodeMenu} />))}
      {selectedPath.map((row) => (
        <Crumb
          key={`selected/${rowIdOf(row)}`}
          row={row}
          badges={badgesOf(row)}
          className={row === selected ? 'node-breadcrumb-item node-breadcrumb-selected' : 'node-breadcrumb-item'}
          current={row === selected ? 'location' : undefined}
          onNavigate={onNavigate}
          onNodeMenu={onNodeMenu}
        />
      ))}
    </nav>
  );
}
