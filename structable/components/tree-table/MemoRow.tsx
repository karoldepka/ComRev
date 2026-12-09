'use client';

import { memo, type ReactNode } from 'react';

type Props = {
  /** Renders the row (a closure over the table's current state). */
  render: () => ReactNode;
  /** Everything the row shows depends on: it renders again only when one of these changed (Object.is). */
  deps: readonly unknown[];
};

const sameDeps = (prev: Props, next: Props) =>
  prev.deps.length === next.deps.length && prev.deps.every((dep, index) => Object.is(dep, next.deps[index]));

/**
 * A row of a big table that skips renders which do not concern it: moving the cursor re-renders the two rows
 * it leaves and enters, not all of them. Its event handlers must read the current state through a ref.
 */
const MemoRow = memo(function MemoRow({ render }: Props) {
  return <>{render()}</>;
}, sameDeps);

export default MemoRow;
