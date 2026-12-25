'use client';

import { useState } from 'react';
import { changesOffered, givenBy, principalLabel, type AskRefusal, type GivenAccess, type NodeSharing, type SharedGrant } from '../../services/sharing';
import AccessSelect from './AccessSelect';

type Props = {
  people: readonly SharedGrant[];
  sharing: NodeSharing;
  ask: AskRefusal;
  onChange: (principal: string, given: GivenAccess | null) => void;
  /** Opens an email to them with the link. */
  onEmail: (grant: SharedGrant) => void;
};

/** The people it is shared with, each with what they may do: changed or taken away here, as far as the reader may. */
export default function PeopleWithAccess({ people, sharing, ask, onChange, onEmail }: Props) {
  /** Removing your own access takes a second tap (you may lose the node). */
  const [confirming, setConfirming] = useState<string | null>(null);
  const isMe = (grant: SharedGrant) => sharing.me.includes(grant.principal);

  const change = (grant: SharedGrant, given: GivenAccess | null) => {
    if (!given && isMe(grant) && confirming !== grant.principal) {
      setConfirming(grant.principal);
      return;
    }
    setConfirming(null);
    onChange(grant.principal, given);
  };

  if (people.length === 0) return null;
  return (
    <ul className="share-list" aria-label="People with access">
      {people.map((grant) => {
        const { offered, removable } = changesOffered(sharing, grant.principal, ask);
        return (
          <li key={grant.principal} className="share-item">
            <span className="share-who">
              {principalLabel(grant.principal, grant.email)}
              {isMe(grant) && <span className="share-meta"> (you)</span>}
              {confirming === grant.principal && <span className="share-hint"> Choose “Give up my access” again to lose it.</span>}
            </span>
            <AccessSelect
              value={confirming === grant.principal ? null : givenBy(grant)}
              offered={offered}
              disabled={!removable && offered.length <= 1}
              removable={removable}
              noneLabel={isMe(grant) ? 'Give up my access' : undefined}
              label={`Access of ${principalLabel(grant.principal, grant.email)}`}
              onChange={(given) => change(grant, given)}
            />
            {grant.principal.startsWith('email:') && (
              <button
                type="button"
                className="share-icon-btn"
                title="Email them the link"
                aria-label={`Email ${principalLabel(grant.principal)} the link`}
                onClick={() => onEmail(grant)}
              >✉</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
