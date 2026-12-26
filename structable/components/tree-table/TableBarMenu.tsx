'use client';

import React, { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Ellipsis, Presentation } from 'lucide-react';

type Props = {
  /** Opens the slideshow; undefined where there is none (columns setup). */
  onSlideshow?: () => void;
  slideshowHint: string;
  /** The pivot table's menu item (PivotButton in its menu form), when pivots are offered. */
  children?: React.ReactNode;
};

/**
 * The table bar's overflow menu, shown on phones only (CSS): the slideshow and the pivot table
 * live here instead of taking bar space next to the totals. On wider screens their own buttons
 * show in the bar and this menu is hidden.
 */
export default function TableBarMenu({ onSlideshow, slideshowHint, children }: Props) {
  const [open, setOpen] = useState(false);
  if (!onSlideshow && !children) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="table-bar-menu-button"
          aria-label="More table views: slideshow and pivot table"
          title="More table views"
        >
          <Ellipsis size={18} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="table-actions-popover table-bar-menu-popover"
          aria-label="More table views"
        >
          {onSlideshow && (
            <button
              type="button"
              className="table-actions-item"
              title={`Slideshow: the nodes one at a time (${slideshowHint})`}
              onClick={() => { setOpen(false); onSlideshow(); }}
            >
              <Presentation size={16} aria-hidden />
              <span>Slideshow</span>
            </button>
          )}
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
