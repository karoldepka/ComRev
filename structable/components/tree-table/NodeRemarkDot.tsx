import type { ApiRemark } from '../../types/table';

/** The mark in a node's '#' cell when the whole node has a note or comment (its cells mark their own). */
export default function NodeRemarkDot({ remarks }: { remarks?: ApiRemark[] }) {
  const kinds = [...new Set((remarks ?? []).map((remark) => remark.kind))];
  if (kinds.length === 0) return null;
  const title = (remarks ?? []).map((remark) => `${remark.kind === 'note' ? 'Note' : 'Comment'}: ${remark.body}`).join('\n');
  return <span className="cell-dot node-remark-dot" title={title} aria-label={kinds.join(' and ')} />;
}
