import type { ClassBadge } from './classBadges';
import { coloredStyle } from '../../services/themeColors';
import { BADGE_SIZE, glyphPlace } from '../../utils/glyphPlace';

/** A name's first letter; a whole emoji where the name starts with one, never half of its code. */
const initialOf = (name: string): string => ([...name.trim()][0] ?? '?').toUpperCase();

/** A class on a node: its icon (an emoji), else its initial on a disc of its colour. */
export default function ClassBadgeIcon({ badge }: { badge: ClassBadge }) {
  const text = badge.icon || initialOf(badge.name);
  return (
    <svg
      className={badge.icon ? 'class-badge' : 'class-badge class-badge-initial'}
      style={badge.icon ? undefined : coloredStyle(badge.color)}
      viewBox={`0 0 ${BADGE_SIZE} ${BADGE_SIZE}`}
      aria-hidden
    >
      <text {...glyphPlace(text, badge.icon ? 'icon' : 'initial')}>{text}</text>
    </svg>
  );
}
