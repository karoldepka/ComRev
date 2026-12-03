'use client';

import { Pin, X } from 'lucide-react';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { toolbarPins$, unpin } from '../services/toolbarPins';
import ItemLink from './ItemLink';

/**
 * Nodes pinned to the top bar ("Pin to top bar" in a node's menu): a click opens the node (zoomed into, in its
 * table); × unpins.
 */
export default function ToolbarPins() {
  const pins = useBehaviorSubject(toolbarPins$, []);
  if (pins.length === 0) return null;
  return (
    <nav className="toolbar-pins" aria-label="Pinned nodes">
      {pins.map((pin) => (
        <span key={`${pin.tableId}/${pin.rowId}`} className="toolbar-pin">
          <ItemLink
            tableId={pin.tableId}
            rowId={pin.rowId}
            title={pin.title}
            badges={pin.badges}
            fallbackIcon={<Pin aria-hidden="true" size={12} strokeWidth={2} />}
            className="toolbar-pin-link"
          />
          <button
            type="button"
            className="toolbar-pin-unpin"
            aria-label={`Unpin "${pin.title}" from the top bar`}
            title="Unpin"
            onClick={() => unpin(pin.tableId, pin.rowId)}
          >
            <X aria-hidden="true" size={12} strokeWidth={2} />
          </button>
        </span>
      ))}
    </nav>
  );
}
