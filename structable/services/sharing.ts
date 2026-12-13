import { backendFetch, REST_BASE } from './apiBase';

/** Access levels, lowest first; each includes the ones before it (same order as sync_core::access). */
export const ACCESS_LEVELS = ['view', 'note', 'comment', 'edit', 'admin', 'owner'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  view: 'Can view',
  note: 'Can add notes',
  comment: 'Can comment (and add notes)',
  edit: 'Can edit',
  admin: 'Can edit and share',
  owner: 'Owner',
};

export const rankOf = (level: string): number => ACCESS_LEVELS.indexOf(level as AccessLevel) + 1;

/** Anyone, signed in or not. */
export const PUBLIC_PRINCIPAL = 'public';
/** Registry whose rows are the tables: sharing a whole table shares row `<table id>` of it. */
export const TABLES_REGISTRY = 'tables';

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
  note: 'view it and add notes',
  comment: 'view it, add notes and comment',
  edit: 'view, comment on and edit it',
  admin: 'view, comment on and edit it, and share it with others',
  owner: 'do anything with it, as an owner',
};

/** The link that opens what is shared: a table, or its table zoomed into the node. */
export function sharedLink(tableId: string, rowIds: string[], location: Pick<Location, 'origin' | 'pathname'>): string {
  if (tableId === TABLES_REGISTRY && rowIds.length === 1) return `${location.origin}/t/${encodeURIComponent(rowIds[0])}`;
  const base = `${location.origin}${location.pathname}`;
  return rowIds.length === 1 ? `${base}?${new URLSearchParams({ node: rowIds[0] })}` : base;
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
  /** Granted on a node above (or the table), not on this node. */
  inherited: boolean;
  /** For user: principals of known users. */
  email: string | null;
  when_created: string;
};

export type NodeSharing = {
  my_level: AccessLevel | 'none';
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

/** `grants` with this node's grant for `principal` set to `level` ('' removes it). */
export function withDirectGrant(grants: SharedGrant[], tableId: string, rowId: string, principal: string, level: AccessLevel | ''): SharedGrant[] {
  const others = grants.filter((grant) => grant.inherited || grant.principal !== principal);
  if (!level) return others;
  const previous = grants.find((grant) => !grant.inherited && grant.principal === principal);
  return [...others, {
    table_id: tableId,
    row_id: rowId,
    principal,
    level,
    inherited: false,
    email: previous?.email ?? null,
    when_created: previous?.when_created ?? new Date().toISOString(),
  }];
}

/** A principal in words: "Anyone with the link", an email, or "a person" (an id we have no email for). */
export function principalLabel(principal: string, email?: string | null): string {
  if (principal === PUBLIC_PRINCIPAL) return 'Anyone with the link';
  if (principal.startsWith('email:')) return principal.slice('email:'.length);
  return email ?? 'A person (no email known)';
}
