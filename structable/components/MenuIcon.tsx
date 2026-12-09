import type { LucideIcon } from 'lucide-react';

/** The icon in front of a menu item's label (decorative: the label says what it does). */
export default function MenuIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon size={14} strokeWidth={2} className="menu-icon" aria-hidden="true" />;
}
