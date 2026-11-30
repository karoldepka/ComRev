'use client';

import { ChevronRight, Home } from 'lucide-react';
import type { DataRow } from '../../types/table';
import { rowTitle } from './search';
import { SHORTCUT_HINTS } from './outliner';

type Props = {
  /** Top-down path to the zoomed node (last = the node shown). */
  path: DataRow[];
  onNavigate: (rowId: string | null) => void;
};

/**
 * Where the zoomed view sits: virtual root (whole table) › ancestors › current node. Every crumb but the last
 * zooms out to it. An empty path means the zoomed node is still loading.
 */
export default function NodeBreadcrumb({ path, onNavigate }: Props) {
  const current = path[path.length - 1];
  return (
    <nav className="node-breadcrumb" aria-label="Zoomed node">
      <button
        type="button"
        className="node-breadcrumb-item"
        title={`Whole table (${SHORTCUT_HINTS.zoomOut} steps out)`}
        aria-label="Whole table"
        onClick={() => onNavigate(null)}
      >
        <Home size={16} />
      </button>
      {path.length === 0 && (
        <span className="node-breadcrumb-step">
          <ChevronRight size={14} aria-hidden className="node-breadcrumb-separator" />
          <span className="node-breadcrumb-current node-breadcrumb-loading" aria-current="page">Loading…</span>
        </span>
      )}
      {path.map((row) => {
        const id = String(row['id'] ?? '');
        const isCurrent = row === current;
        return (
          <span key={id} className="node-breadcrumb-step">
            <ChevronRight size={14} aria-hidden className="node-breadcrumb-separator" />
            {isCurrent ? (
              <span className="node-breadcrumb-current" aria-current="page">{rowTitle(row) || 'Untitled'}</span>
            ) : (
              <button type="button" className="node-breadcrumb-item" onClick={() => onNavigate(id)}>
                {rowTitle(row) || 'Untitled'}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}
