'use client';

import type { AttributeValue } from './nodeAttributeValues';

/** What the node about to be deleted holds, to read before it goes: its filled attributes, then the empty ones named. */
export default function DeletedNodeAttributes({ filled, empty }: { filled: AttributeValue[]; empty: string[] }) {
  if (filled.length === 0 && empty.length === 0) return null;
  return (
    <section className="deleted-node-attributes" aria-label="Its attributes">
      {filled.length > 0 && (
        <dl className="deleted-node-attribute-list">
          {filled.map(({ columnId, label, text }) => (
            <div key={columnId} className="deleted-node-attribute">
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      )}
      {empty.length > 0 && <p className="dialog-hint">Empty: {empty.join(', ')}</p>}
    </section>
  );
}
