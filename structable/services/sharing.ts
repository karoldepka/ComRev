import { ACCESS_LEVELS, rankOf, type Access, type AccessLevel } from './access';
import { backendFetch, REST_BASE } from './apiBase';
import { nodeAddress, tablePath } from './nodeAddress';

/** What a grant gives: a level and, for an editor, up to which level they may share it further ('none': not). */
export type GivenAccess = { level: AccessLevel; shareUpTo: AccessLevel | 'none' };

const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  view: 'Can view',
  comment: 'Can comment',
  note: 'Can comment and add notes',
  edit: 'Can edit',
  admin: 'Admin: edits, and shares with anyone',
  owner: 'Owner',
};

/** An access in words, as the Share dialog lists it. */
export function accessLabel({ level, shareUpTo }: GivenAccess): string {
  if (level !== 'edit' || shareUpTo === 'none') return ACCESS_LEVEL_LABELS[level];
  return `Can edit, and share ${SHARED_FOR[shareUpTo]}`;
}

const SHARED_FOR: Record<AccessLevel, string> = {
  view: 'for viewing',
  comment: 'for commenting',
  note: 'for notes',
  edit: 'for editing',
  admin: 'for editing',
  owner: 'for editing',
};

/** Every access the dialog offers, the least first. */
export const GIVABLE: readonly GivenAccess[] = ACCESS_LEVELS.flatMap((level): GivenAccess[] => (level === 'edit'
  ? [
      { level, shareUpTo: 'none' },
      { level, shareUpTo: 'view' },
      { level, shareUpTo: 'comment' },
      { level, shareUpTo: 'note' },
      { level, shareUpTo: 'edit' },
    ]
  : [{ level, shareUpTo: 'none' }]));

/** An access as one text (a choice of the dialog's lists): "edit", "edit+view". */
export const accessKey = ({ level, shareUpTo }: GivenAccess): string => (level === 'edit' && shareUpTo !== 'none' ? `${level}+${shareUpTo}` : level);

export function accessOfKey(key: string): GivenAccess {
  const [level, shareUpTo = 'none'] = key.split('+');
  return { level: level as AccessLevel, shareUpTo: shareUpTo as GivenAccess['shareUpTo'] };
}

/** Anyone, signed in or not. */
export const PUBLIC_PRINCIPAL = 'public';
/** Registry whose rows are the tables: sharing a whole table shares row `<table id>` of it. */
export const TABLES_REGISTRY = 'tables';

export const userPrincipal = (userId: string): string => `user:${userId}`;
export const emailPrincipal = (email: string): string => `email:${email.trim().toLowerCase()}`;

export const isEmail = (text: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());

/** Addresses typed or pasted into one box ("ana@x.org, bob@y.org; Cy <cy@z.org>"), each once, lowercased. */
export function emailsIn(text: string): string[] {
  const words = text.split(/[\s,;]+/).map((word) => word.replace(/^<|>$/g, '')).filter(Boolean);
  return [...new Set(words.map((word) => word.toLowerCase()))];
}

/** What a level lets someone do, to end a sentence "You can …". */
const LEVEL_ABILITIES: Record<AccessLevel, string> = {
  view: 'view it',
  comment: 'view it and comment',
  note: 'view it, comment and add notes',
  edit: 'view, comment on and edit it',
  admin: 'view, comment on and edit it, and share it with others',
  owner: 'do anything with it, as an owner',
};

/** The link that opens what is shared: a table, or its table zoomed into the node. */
export function sharedLink(tableId: string, rowIds: string[], location: Pick<Location, 'origin' | 'pathname'>): string {
  if (tableId === TABLES_REGISTRY && rowIds.length === 1) return `${location.origin}${tablePath(rowIds[0])}`;
  return `${location.origin}${nodeAddress(location.pathname, rowIds.length === 1 ? rowIds[0] : null)}`;
}

/** A `mailto:` link telling `to` (empty: you pick who in your email app) that `subject` is shared at `level`. */
export function shareEmailLink(to: string[], subject: string, level: AccessLevel, link: string): string {
  const params = new URLSearchParams({
    subject: `Shared with you: ${subject}`,
    body: `I shared ${subject} with you. You can ${LEVEL_ABILITIES[level]}:\n\n${link}\n`,
  });
  // mailto wants %20 for spaces, not +.
  return `mailto:${to.map(encodeURIComponent).join(',')}?${params.toString().replace(/\+/g, '%20')}`;
}

export type SharedGrant = {
  table_id: string;
  row_id: string;
  principal: string;
  level: AccessLevel;
  /** For an editor: up to which level they may share it further. */
  share_up_to?: AccessLevel | 'none';
  /** The user who gave it (null: not known, or signed out). */
  who_created?: string | null;
  /** Their email, for who manages the sharing. */
  given_by_email?: string | null;
  /** Granted on a node above (or the table), not on this node. */
  inherited: boolean;
  /** For user: principals of known users. */
  email: string | null;
  when_created: string;
};

/** What a grant gives. */
export const givenBy = (grant: SharedGrant): GivenAccess => ({ level: grant.level, shareUpTo: grant.share_up_to ?? 'none' });

export type NodeSharing = {
  my_level: AccessLevel | 'none';
  /** The most the reader may give others. */
  my_share_up_to?: AccessLevel | 'none';
  /** What anyone with the link may do. */
  public_level?: Access;
  /** Principals the viewer acts as (to mark "you"). */
  me: string[];
  grants: SharedGrant[];
};

/** REST path of a node's sharing (also the key of its offline copy). */
export const sharingPath = (tableId: string, rowId: string): string =>
  `/sharing?${new URLSearchParams({ table_id: tableId, row_id: rowId })}`;

/** Who has access to a node, from the server (see SyncClient.fetchNodeSharing for the offline-first read). */
export async function fetchLiveNodeSharing(tableId: string, rowId: string): Promise<NodeSharing> {
  const response = await backendFetch(`${REST_BASE}${sharingPath(tableId, rowId)}`);
  if (!response.ok) throw new Error(`Could not read who has access (${response.status}): ${await response.text()}`);
  return response.json();
}

/** What a change of a grant (its operation's data) gives; null: it takes the access away. */
export function givenAccess(data: Record<string, unknown>): GivenAccess | null {
  const level = String(data['level'] ?? '');
  return level ? { level: level as AccessLevel, shareUpTo: (String(data['share_up_to'] ?? '') || 'none') as GivenAccess['shareUpTo'] } : null;
}

/** `grants` with this node's grant for `principal` set to `given` (null removes it). */
export function withDirectGrant(grants: SharedGrant[], tableId: string, rowId: string, principal: string, given: GivenAccess | null): SharedGrant[] {
  const others = grants.filter((grant) => grant.inherited || grant.principal !== principal);
  if (!given) return others;
  const previous = grants.find((grant) => !grant.inherited && grant.principal === principal);
  return [...others, {
    table_id: tableId,
    row_id: rowId,
    principal,
    level: given.level,
    share_up_to: given.shareUpTo,
    who_created: previous?.who_created,
    inherited: false,
    email: previous?.email ?? null,
    when_created: previous?.when_created ?? new Date().toISOString(),
  }];
}

// ── What may be offered (the shared rule: sync_model::access::grant_change_refusal) ───────────────────────────

/** Asks the rule why the server would refuse a change (null: it would not); see SyncClient.grantRefusal. */
export type AskRefusal = (change: GrantQuestion) => string | null;

/** One change of who has access, as the rule is asked about it. */
export type GrantQuestion = {
  /** What whoever changes it may do with the table or node. */
  actor: GivenAccess;
  principal: string;
  current: GivenAccess | null;
  wanted: GivenAccess | null;
  /** Whoever changes it gave it. */
  givenByActor: boolean;
  /** It is the access of whoever changes it. */
  own: boolean;
  anotherOwner: boolean;
};

/** What `sharing` lets its reader change about `principal`'s own grant there. */
export function changesOffered(sharing: NodeSharing, principal: string, ask: AskRefusal): { offered: GivenAccess[]; removable: boolean } {
  const direct = sharing.grants.find((grant) => !grant.inherited && grant.principal === principal);
  const myId = sharing.me.find((mine) => mine.startsWith('user:'))?.slice('user:'.length);
  const question: Omit<GrantQuestion, 'wanted'> = {
    actor: { level: sharing.my_level as AccessLevel, shareUpTo: sharing.my_share_up_to ?? 'none' },
    principal,
    current: direct ? givenBy(direct) : null,
    givenByActor: Boolean(myId && direct?.who_created === myId),
    own: principal !== PUBLIC_PRINCIPAL && sharing.me.includes(principal),
    anotherOwner: sharing.grants.some((grant) => grant.level === 'owner' && grant !== direct),
  };
  const allowed = (wanted: GivenAccess | null) => ask({ ...question, wanted }) === null;
  return { offered: GIVABLE.filter(allowed), removable: Boolean(direct) && allowed(null) };
}

/** Whom `principal` gave access here, and whom those did (the link for everyone too); not who has it from elsewhere. */
export function broughtInBy(grants: readonly SharedGrant[], principal: string): SharedGrant[] {
  const direct = grants.filter((grant) => !grant.inherited);
  const gave = (giver: string, grant: SharedGrant) => giver === userPrincipal(grant.who_created ?? '') || giver === emailPrincipal(grant.given_by_email ?? '');
  const found = new Set<SharedGrant>();
  const givers = [principal];
  for (const giver of givers) {
    for (const grant of direct) {
      if (grant.principal === principal || found.has(grant) || !gave(giver, grant)) continue;
      found.add(grant);
      givers.push(grant.principal);
    }
  }
  return [...found];
}

/**
 * What the Share dialog goes by before who has access is read (several nodes, or no copy offline): the level
 * already known of what is shared (the lowest, of several), not an owner's by default. Nothing known: everything
 * is offered and the server refuses what is not allowed. No grants are known either way.
 */
export function seedSharing(levels: readonly Access[], shareUpTo: Access): NodeSharing {
  const known = levels.filter((level): level is AccessLevel | 'none' => level !== undefined);
  const lowest = known.sort((a, b) => rankOf(a) - rankOf(b))[0];
  return { my_level: lowest ?? 'owner', my_share_up_to: shareUpTo, me: [], grants: [] };
}

/** Whether `given` opens what anyone with the link may do wider than `value` already does (a preview is shown). */
export function isPublicIncrease(value: GivenAccess | null, given: GivenAccess | null): boolean {
  return given !== null && (value === null || rankOf(given.level) > rankOf(value.level));
}

/** Whom `principal` brought in, split by whether whoever removes them may take theirs away too. */
export function broughtInSplit(
  grants: readonly SharedGrant[],
  principal: string,
  removable: (grant: SharedGrant) => boolean,
): { removable: SharedGrant[]; staying: SharedGrant[] } {
  const people = broughtInBy(grants, principal);
  return { removable: people.filter(removable), staying: people.filter((grant) => !removable(grant)) };
}

/** A principal in words: "Anyone with the link", an email, or "a person" (an id we have no email for). */
export function principalLabel(principal: string, email?: string | null): string {
  if (principal === PUBLIC_PRINCIPAL) return 'Anyone with the link';
  if (principal.startsWith('email:')) return principal.slice('email:'.length);
  return email ?? 'A person (no email known)';
}
