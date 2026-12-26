'use client';

import { principalLabel, type SharedGrant } from '../../services/sharing';

/** People who have access from someone who has none any more; `staying`: theirs cannot be taken away here. */
export type LeftBehind = { by: string; people: readonly SharedGrant[]; staying?: readonly SharedGrant[] };

type Props = LeftBehind & { onRemove: () => void; onKeep: () => void };

/** Someone's access was taken away: whether those they gave access lose it too. */
export default function BroughtIn({ by, people, staying = [], onRemove, onKeep }: Props) {
  const namesOf = (grants: readonly SharedGrant[]) => grants.map((grant) => principalLabel(grant.principal, grant.email)).join(', ');
  return (
    <div className="share-notice" role="status">
      {people.length > 0 && <p>{by} had given access to {namesOf(people)}, who still {people.length === 1 ? 'has' : 'have'} it.</p>}
      {staying.length > 0 && (
        <p>{by} had also given access to {namesOf(staying)}, who still {staying.length === 1 ? 'has' : 'have'} it:
          you cannot take theirs away here.</p>
      )}
      <div className="share-preview-actions">
        {people.length > 0 && (
          <button type="button" className="dialog-btn-secondary" onClick={onRemove}>Take {people.length === 1 ? 'it' : 'theirs'} away too</button>
        )}
        <button type="button" className="dialog-btn-secondary" onClick={onKeep}>{people.length > 0 ? 'Keep' : 'OK'}</button>
      </div>
    </div>
  );
}
