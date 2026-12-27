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

/**
 * A level as the server says it. Empty, as a server that does not tell levels leaves it (protobuf's default), or a
 * level this app has not heard of: not known.
 */
export const levelSaid = (said: unknown): Access => (typeof said === 'string' && (said === 'none' || rankOf(said) > 0) ? said as Access : undefined);

/** What a row says of its reader's level, where it differs from that on its table. */
export const MY_LEVEL_FIELD = 'my_level';

/** Someone's level on a row of a table on which they have `ofTable`. */
export const accessOfRow = (row: DataRow | undefined, ofTable: Access): Access => levelSaid(row?.[MY_LEVEL_FIELD]) ?? ofTable;

/** A link to something its reader may not read, as it shows (docs/auth.md): without its name, and without its id. */
export const PRIVATE_ITEM = 'Private item';

/**
 * What a link to a node is called here: its name when the node is among those this reader may read; when it is
 * not, `PRIVATE_ITEM` once that is known (`settled`: the table it would be read from has answered, or refused),
 * and an ellipsis while that is still being found out — never the id, which may itself be a name someone chose.
 */
export function linkedTitle(name: string | undefined, settled: boolean): string {
  return name ?? (settled ? PRIVATE_ITEM : '…');
}

/** Why a change is not offered, in words for someone with `access`. */
export function whyNotAllowed(access: Access, needed: AccessLevel): string | null {
  if (allows(access, needed)) return null;
  if (access === 'none') return 'This is no longer shared with you.';
  if (needed === 'admin' || needed === 'owner') return 'Only its admins and owners can do that.';
  return `You can ${ABILITIES[access as AccessLevel]} here, not ${NEEDED[needed]}.`;
}

/** The row a flag is on, by its key (`<row id>:<column id>`); null: a column header (`header:<column id>`). */
export function rowOfFlagKey(key: string): string | null {
  if (key.startsWith('header:')) return null;
  const at = key.lastIndexOf(':');
  return at > 0 ? key.slice(0, at) : key;
}

/** What a grant change would give; null: it takes the access away. */
export type GrantGiven = { level: AccessLevel; shareUpTo: AccessLevel | 'none' } | null;

/**
 * Why a change of who has access must not be queued, as far as the actor's known level and right to share tell
 * (the same rule as sync_model::access::grant_change_refusal, for what is known here). Null: queue it — what
 * this device does not know (whose grant it was, what they had before) the server still decides.
 */
export function whyNotGrant(actor: Access, shareUpTo: Access, principal: string, given: GrantGiven, own: boolean): string | null {
  if (own && given === null) return null; // everyone may give up their own access
  if (principal === 'public') {
    if (given && (rankOf(given.level) > rankOf('edit') || given.shareUpTo !== 'none')) {
      return 'Anyone with the link can get edit access at most, without the right to share.';
    }
    return allows(actor, 'admin') ? null : 'Only its admins and owners can change what anyone with the link may do.';
  }
  if (actor === undefined || actor === 'owner') return null;
  if (actor === 'admin') {
    return given && rankOf(given.level) >= rankOf('admin') ? 'Only an owner can make someone an admin or an owner.' : null;
  }
  if (actor !== 'edit') return whyNotAllowed(actor, 'edit') ?? 'You cannot share this.';
  // An editor: only with a right to share, up to that level, and never the right to share itself.
  if (shareUpTo === 'none') return 'You can edit this, but not share it. Its admins and owners can.';
  if (given && given.shareUpTo !== 'none') return 'Only an admin or an owner can let others share.';
  if (given && rankOf(given.level) >= rankOf('admin')) return 'Only an owner can make someone an admin or an owner.';
  if (given && shareUpTo !== undefined && rankOf(given.level) > rankOf(shareUpTo)) {
    return `You may share this up to ${shareUpTo} access, not ${given.level}.`;
  }
  return null;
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
