'use client';

import { principalLabel, type SharedGrant } from '../../services/sharing';

/** People who have access from someone who has none any more. */
export type LeftBehind = { by: string; people: readonly SharedGrant[] };

type Props = LeftBehind & { onRemove: () => void; onKeep: () => void };

/** Someone's access was taken away: whether those they gave access lose it too. */
export default function BroughtIn({ by, people, onRemove, onKeep }: Props) {
  const names = people.map((grant) => principalLabel(grant.principal, grant.email));
  return (
    <div className="share-notice" role="status">
      <p>{by} had given access to {names.join(', ')}, who still {people.length === 1 ? 'has' : 'have'} it.</p>
      <div className="share-preview-actions">
        <button type="button" className="dialog-btn-secondary" onClick={onRemove}>Take {people.length === 1 ? 'it' : 'theirs'} away too</button>
        <button type="button" className="dialog-btn-secondary" onClick={onKeep}>Keep</button>
      </div>
    </div>
  );
}
