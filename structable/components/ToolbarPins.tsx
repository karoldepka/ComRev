'use client';

import { Pin, X } from 'lucide-react';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { toolbarPins$, unpin, type ToolbarPin } from '../services/toolbarPins';
import ItemLink from './ItemLink';
import { badgesOfClasses, knownClassBadges$, type ClassBadge } from './tree-table/classBadges';

/**
 * A pin's class icons as the classes are now (a pin saved before pins kept classes: its table's class), else
 * as last seen.
 */
function pinBadges(pin: ToolbarPin, known: ReadonlyMap<string, ClassBadge>): ClassBadge[] {
  const current = badgesOfClasses(known, pin.classIds ?? [pin.tableId]);
  return current.length > 0 ? current : pin.badges ?? [];
}

/**
 * Nodes pinned to the top bar ("Pin to top bar" in a node's menu): a click opens the node (zoomed into, in its
 * table); × unpins.
 */
export default function ToolbarPins() {
  const pins = useBehaviorSubject(toolbarPins$, []);
  const knownBadges = useBehaviorSubject(knownClassBadges$, knownClassBadges$.value);
  if (pins.length === 0) return null;
  return (
    <nav className="toolbar-pins" aria-label="Pinned nodes">
      {pins.map((pin) => (
        <span key={`${pin.tableId}/${pin.rowId}`} className="toolbar-pin">
          <ItemLink
            tableId={pin.tableId}
            rowId={pin.rowId}
            title={pin.title}
            badges={pinBadges(pin, knownBadges)}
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
