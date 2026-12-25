/**
 * What someone may do with a table or a node. The server decides (sync_model::access, the same rules on both sides);
 * with this the app offers only what the server will take.
 */
import type { DataRow } from '../types/table';

/** Access levels, lowest first; each includes the ones before it (the same order as sync_model::access). */
export const ACCESS_LEVELS = ['view', 'comment', 'note', 'edit', 'admin', 'owner'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** Someone's level on something; 'none': they may not open it. Undefined: not known (nothing read yet). */
export type Access = AccessLevel | 'none' | undefined;

/** From none = 0 to owner = 6. */
export const rankOf = (level: string): number => ACCESS_LEVELS.indexOf(level as AccessLevel) + 1;

/** Whether `access` includes `needed`. While it is not known, yes: the server refuses what is not allowed. */
export const allows = (access: Access, needed: AccessLevel): boolean => access === undefined || rankOf(access) >= rankOf(needed);

/** What a row says of its reader's level, where it differs from that on its table. */
export const MY_LEVEL_FIELD = 'my_level';

/** Someone's level on a row of a table on which they have `ofTable`. */
export function accessOfRow(row: DataRow | undefined, ofTable: Access): Access {
  const own = row?.[MY_LEVEL_FIELD];
  return typeof own === 'string' && (own === 'none' || rankOf(own) > 0) ? own as Access : ofTable;
}

/** Why a change is not offered, in words for someone with `access`. */
export function whyNotAllowed(access: Access, needed: AccessLevel): string | null {
  if (allows(access, needed)) return null;
  if (access === 'none') return 'This is no longer shared with you.';
  if (needed === 'admin' || needed === 'owner') return 'Only its admins and owners can do that.';
  return `You can ${ABILITIES[access as AccessLevel]} here, not ${NEEDED[needed]}.`;
}

/** What a level lets someone do, to end "You can … here". */
const ABILITIES: Record<AccessLevel, string> = {
  view: 'only read',
  comment: 'read and comment',
  note: 'read, comment and add notes',
  edit: 'edit',
  admin: 'edit and share',
  owner: 'do everything',
};

const NEEDED: Record<'view' | 'comment' | 'note' | 'edit', string> = {
  view: 'read',
  comment: 'comment',
  note: 'add notes',
  edit: 'change anything',
};
