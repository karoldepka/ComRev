'use client';

import { createContext, useContext } from 'react';
import { splitTags } from '../utils/tags';

/** What clicking a tag does (the table: show only the nodes with it); none: tags are only marked. */
export const TagClickContext = createContext<((tag: string) => void) | null>(null);

/** Plain text with its #tags and @mentions as chips; a click on one shows the nodes that have it (Workflowy). */
export default function TaggedText({ text, interactive = true }: { text: string; interactive?: boolean }) {
  const onTag = useContext(TagClickContext);
  const clickable = interactive && onTag !== null;
  return (
    <>
      {splitTags(text).map((part, index) => {
        if ('text' in part) return <span key={index}>{part.text}</span>;
        if (!clickable) return <span key={index} className="tag-chip">{part.tag}</span>;
        return (
          <button
            key={index}
            type="button"
            className="tag-chip"
            title={`Show only the nodes with ${part.tag}`}
            // Not a click on the cell (which would select it or start editing).
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onTag(part.tag); }}
          >
            {part.tag}
          </button>
        );
      })}
    </>
  );
}
