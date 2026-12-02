'use client';

import { createPortal } from 'react-dom';
import { useClampedMenuPosition, type MenuAnchor } from '../hooks/useClampedMenuPosition';
import { useMenuKeyboard } from '../hooks/useMenuKeyboard';
import { useMenuFilter } from './MenuFilter';

type Props = {
  anchor: MenuAnchor;
  className: string;
  children: React.ReactNode;
  /** Escape closes the menu. */
  onClose?: () => void;
  /** A search box on top filters the actions (typing on an action does too). */
  searchable?: boolean;
};

/**
 * A menu rendered on <body>, so table scroll containers can't offset or clip it, and kept inside the window.
 * Keyboard-navigable: its first item gets focus; ↑/↓, Home/End, Tab, first letter; Escape closes.
 */
export default function AnchoredMenu({ anchor, className, children, onClose, searchable = false }: Props) {
  const { ref, style } = useClampedMenuPosition(anchor);
  const filter = useMenuFilter(ref, { enabled: searchable, resetKey: `${anchor.top}:${anchor.left}`, onClose });
  const onKeyDown = useMenuKeyboard(ref, { focusKey: `${anchor.top}:${anchor.left}`, onClose, onTypeToFilter: filter.onTypeToFilter });
  return createPortal(
    <div ref={ref} className={className} style={style} role="menu" tabIndex={-1} onKeyDown={onKeyDown}>
      {filter.search}
      {children}
      {filter.noMatch}
    </div>,
    document.body,
  );
}
