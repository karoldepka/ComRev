'use client';

import { Globe } from 'lucide-react';
import { ACCESS_LEVELS, whyNotAllowed, type Access } from '../services/access';
import { accessLabel } from '../services/sharing';

/** What someone who may not edit can do, in a word or two. */
const LIMITED: Partial<Record<NonNullable<Access>, string>> = { view: 'View only', comment: 'View and comment', note: 'View and add notes' };

/** Next to a name: a globe when anyone with the link may open it, and what its reader may do when that is not all. */
export default function AccessMark({ mine, everyones }: { mine: Access; everyones: Access }) {
  const publicLevel = ACCESS_LEVELS.find((level) => level === everyones);
  const limited = mine && LIMITED[mine];
  return (
    <>
      {publicLevel && (
        <span className="access-globe" role="img" aria-label="Public" title={`Anyone with the link: ${accessLabel({ level: publicLevel, shareUpTo: 'none' }).toLowerCase()}`}>
          <Globe size={14} aria-hidden />
        </span>
      )}
      {limited && <span className="access-limited" title={whyNotAllowed(mine, 'edit') ?? undefined}>{limited}</span>}
    </>
  );
}
