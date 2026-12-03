'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ClassBadge } from './tree-table/classBadges';
import ClassBadgeIcon from './tree-table/ClassBadgeIcon';
import { requestZoom, ZOOM_PARAM } from './tree-table/useNodeZoom';

/** Class icons shown before the name; the rest are named in the tooltip. */
const MAX_BADGES = 2;

/** Address of an item: its table, zoomed into it. */
export const itemHref = (tableId: string, rowId: string): string =>
  `/t/${encodeURIComponent(tableId)}?${ZOOM_PARAM}=${encodeURIComponent(rowId)}`;

/** Table shown on this page (`/t/<id>`), if any. */
const tableIdOfPath = (path: string | null): string | null => {
  const match = path?.match(/^\/t\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

type Props = {
  tableId: string;
  rowId: string;
  title: string;
  /** The item's classes (their icons show before the name). */
  badges?: ClassBadge[];
  /** Shown instead when the item has no classes. */
  fallbackIcon?: ReactNode;
  className?: string;
  /** Called when the link is followed (e.g. to close the dialog it is in). */
  onNavigate?: () => void;
};

/**
 * A link to an item (any object: node, class, table row), with its class icons: opens the item (its table,
 * zoomed into it). Within the same table it zooms in place, without loading the page; Ctrl/Cmd/Shift-click
 * opens it in a new tab or window as usual.
 */
export default function ItemLink({ tableId, rowId, title, badges = [], fallbackIcon, className, onNavigate }: Props) {
  const currentTableId = tableIdOfPath(usePathname());
  const classNames = badges.map((badge) => badge.name).join(', ');
  return (
    <Link
      href={itemHref(tableId, rowId)}
      className={['item-link', className].filter(Boolean).join(' ')}
      title={[title, classNames && `(${classNames})`].filter(Boolean).join(' ')}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
        onNavigate?.();
        if (tableId !== currentTableId) return;
        event.preventDefault();
        requestZoom(rowId);
      }}
    >
      {badges.length > 0
        ? badges.slice(0, MAX_BADGES).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)
        : fallbackIcon}
      <span className="item-link-title">{title || '(no name)'}</span>
    </Link>
  );
}
