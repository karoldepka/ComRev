import type { ClassBadge } from './classBadges';
import ClassBadgeIcon from './ClassBadgeIcon';

type Props = {
  badges: ClassBadge[];
  maxVisible?: number;
  showOverflow?: boolean;
};

/** Renders a consistent, optionally truncated set of class icons. */
export default function ClassBadgeIcons({ badges, maxVisible = 2, showOverflow = false }: Props) {
  const visible = badges.slice(0, maxVisible);
  const hidden = badges.length - visible.length;
  return (
    <>
      {visible.map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
      {showOverflow && hidden > 0 && <span className="row-handle-more" aria-hidden>+{hidden}</span>}
    </>
  );
}
