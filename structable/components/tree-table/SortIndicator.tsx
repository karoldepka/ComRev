import type { SortDirection } from '../../services/sortLevels';

type Props = {
  /** The column's place among the sort levels: 1 the first, 2 the first "then by"…; 0 not sorted by. */
  level: number;
  dir: SortDirection | undefined;
  /** How many levels the sort has (the number shows only when there are several). */
  levels: number;
};

/** A column header's sort sign: ↕ when not sorted by it, else its direction and, among several levels, its place. */
export default function SortIndicator({ level, dir, levels }: Props) {
  return (
    <span className="sort-indicator" aria-hidden="true">
      {level === 0 || !dir ? '↕' : dir === 'asc' ? '↑' : '↓'}
      {level > 0 && levels > 1 && <sup className="sort-level">{level}</sup>}
    </span>
  );
}
