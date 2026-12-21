import type { SortDirection } from '../../services/sortLevels';

type Props = {
  /** The column's place among the sort levels: 1 the first, 2 the first "then by"… (shown only for a sorted column). */
  level: number;
  dir: SortDirection | undefined;
  /** How many levels the sort has (the number shows only when there are several). */
  levels: number;
};

/** A sorted column's sign in its header: its direction and, among several levels, its place. */
export default function SortIndicator({ level, dir, levels }: Props) {
  return (
    <span className="sort-indicator" aria-hidden="true">
      {dir === 'desc' ? '↓' : '↑'}
      {levels > 1 && <sup className="sort-level">{level}</sup>}
    </span>
  );
}
