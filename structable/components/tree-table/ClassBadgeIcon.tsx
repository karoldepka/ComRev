import type { ClassBadge } from './classBadges';
import { coloredStyle } from '../../services/themeColors';

/** A class on a node: its icon (an emoji), else its initial in its colour. */
export default function ClassBadgeIcon({ badge }: { badge: ClassBadge }) {
  if (badge.icon) return <span className="row-handle-icon" aria-hidden>{badge.icon}</span>;
  return (
    <span className="row-handle-initial" style={coloredStyle(badge.color)} aria-hidden>
      {badge.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}
