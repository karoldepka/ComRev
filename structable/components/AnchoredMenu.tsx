'use client';

import { createPortal } from 'react-dom';
import { useClampedMenuPosition, type MenuAnchor } from '../hooks/useClampedMenuPosition';

type Props = {
  anchor: MenuAnchor;
  className: string;
  children: React.ReactNode;
};

/** A menu rendered on <body>, so table scroll containers can't offset or clip it, and kept inside the window. */
export default function AnchoredMenu({ anchor, className, children }: Props) {
  const { ref, style } = useClampedMenuPosition(anchor);
  return createPortal(
    <div ref={ref} className={className} style={style} role="menu">
      {children}
    </div>,
    document.body,
  );
}
