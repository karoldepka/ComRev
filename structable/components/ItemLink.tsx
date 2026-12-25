'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import type { ClassBadge } from './tree-table/classBadges';
import { itemHref, pageAt } from '../services/nodeAddress';
import AppLink from './AppLink';
import { requestZoom } from './tree-table/useNodeZoom';
import NodeLabel, { nodeTooltip } from './NodeLabel';

type Props = {
  tableId: string;
  rowId: string;
  title: string;
  /** The name as stored (may hold formatting or pictures): shown instead of `title` when given. */
  richTitle?: string;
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
export default function ItemLink({ tableId, rowId, title, richTitle, badges = [], fallbackIcon, className, onNavigate }: Props) {
  const here = pageAt(usePathname());
  const isHere = here?.kind === 'table' && here.id === tableId;
  return (
    <AppLink
      href={itemHref(tableId, rowId)}
      className={['item-link', className].filter(Boolean).join(' ')}
      title={nodeTooltip(title, badges)}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
        onNavigate?.();
        if (!isHere) return;
        event.preventDefault();
        requestZoom(rowId);
      }}
    >
      <NodeLabel title={title} richTitle={richTitle} badges={badges} fallbackIcon={fallbackIcon} />
    </AppLink>
  );
}
