'use client';

import * as Popover from '@radix-ui/react-popover';
import ChildClassesSection from './ChildClassesSection';
import type { RowClass } from '../../types/table';

/** The view's sub-item classes, opened from a node's menu at that menu's place (page coordinates). */
export default function ChildClassesPopover({ anchor, classes, childClassIds, onChange, onClose }: {
  anchor: { top: number; left: number };
  classes: RowClass[];
  childClassIds: string[];
  onChange: (classIds: string[] | null) => void;
  onClose: () => void;
}) {
  return (
    <Popover.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Popover.Anchor asChild>
        <span
          aria-hidden
          style={{ position: 'fixed', top: anchor.top - window.scrollY, left: anchor.left - window.scrollX, width: 1, height: 1 }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={16}
          className="view-settings-popover"
          aria-label="Classes of sub-items in this view"
        >
          <ChildClassesSection classes={classes} childClassIds={childClassIds} onChange={onChange} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
