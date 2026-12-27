'use client';

import { Globe } from 'lucide-react';
import type { Access } from '../services/access';
import { accessLabel } from '../services/sharing';
import { accessMark } from './accessMarks';

/** Next to a name: a globe when anyone with the link may open it, and what its reader may do when that is not all. */
export default function AccessMark({ mine, everyones }: { mine: Access; everyones: Access }) {
  const { publicLevel, limited, limitedTitle } = accessMark(mine, everyones);
  return (
    <>
      {publicLevel && (
        <span className="access-globe" role="img" aria-label="Public" title={`Anyone with the link: ${accessLabel({ level: publicLevel, shareUpTo: 'none' }).toLowerCase()}`}>
          <Globe size={14} aria-hidden />
        </span>
      )}
      {limited && <span className="access-limited" title={limitedTitle}>{limited}</span>}
    </>
  );
}
