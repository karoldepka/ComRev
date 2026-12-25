'use client';

import RichText from './RichText';

/** The note on a cell's value (services/valueNote.ts), after the value, quieter than it; nothing without one. */
export default function ValueNote({ note }: { note: string | undefined }) {
  if (!note) return null;
  return (
    <span className="value-note" title="Note on the value (Alt+N to edit)">
      <RichText text={note} />
    </span>
  );
}
