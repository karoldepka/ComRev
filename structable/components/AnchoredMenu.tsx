'use client';

import { createPortal } from 'react-dom';
import { useClampedMenuPosition, type MenuAnchor } from '../hooks/useClampedMenuPosition';
import { useMenuKeyboard } from '../hooks/useMenuKeyboard';

type Props = {
  anchor: MenuAnchor;
  className: string;
  children: React.ReactNode;
  /** Escape closes the menu. */
  onClose?: () => void;
};

/**
 * A menu rendered on <body>, so table scroll containers can't offset or clip it, and kept inside the window.
 * Keyboard-navigable: its first item gets focus; ↑/↓, Home/End, Tab, first letter; Escape closes.
 */
export default function AnchoredMenu({ anchor, className, children, onClose }: Props) {
  const { ref, style } = useClampedMenuPosition(anchor);
  const onKeyDown = useMenuKeyboard(ref, { focusKey: `${anchor.top}:${anchor.left}`, onClose });
  return createPortal(
    <div ref={ref} className={className} style={style} role="menu" tabIndex={-1} onKeyDown={onKeyDown}>
      {children}
    </div>,
    document.body,
  );
}
