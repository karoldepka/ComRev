'use client';

import Link from 'next/link';
import { Pin, X } from 'lucide-react';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { toolbarPins$, unpin, type ToolbarPin } from '../services/toolbarPins';
import { requestZoom, ZOOM_PARAM } from './tree-table/useNodeZoom';
import ClassBadgeIcon from './tree-table/ClassBadgeIcon';

/** Class icons shown on a chip; the rest are named in its tooltip. */
const MAX_PIN_BADGES = 2;

const pinHref = (pin: ToolbarPin) => `/t/${encodeURIComponent(pin.tableId)}?${ZOOM_PARAM}=${encodeURIComponent(pin.rowId)}`;

/**
 * Nodes pinned to the top bar ("Pin to top bar" in a node's menu): a click zooms into the node, in its table.
 * Same table: zooms in place (no page load); × unpins.
 */
export default function ToolbarPins({ tableId }: { tableId?: string }) {
  const pins = useBehaviorSubject(toolbarPins$, []);
  if (pins.length === 0) return null;
  return (
    <nav className="toolbar-pins" aria-label="Pinned nodes">
      {pins.map((pin) => (
        <span key={`${pin.tableId}/${pin.rowId}`} className="toolbar-pin">
          <Link
            href={pinHref(pin)}
            className="toolbar-pin-link"
            title={[pin.title, pin.badges?.length ? `(${pin.badges.map((badge) => badge.name).join(', ')})` : ''].filter(Boolean).join(' ')}
            onClick={(event) => {
              if (pin.tableId !== tableId || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              requestZoom(pin.rowId);
            }}
          >
            {pin.badges?.length
              ? pin.badges.slice(0, MAX_PIN_BADGES).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)
              : <Pin aria-hidden="true" size={12} strokeWidth={2} />}
            <span className="toolbar-pin-title">{pin.title || '(no name)'}</span>
          </Link>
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
