import { backendFetch, REST_BASE } from './apiBase';

/** Access levels, lowest first; each includes the ones before it (same order as sync_core::access). */
export const ACCESS_LEVELS = ['view', 'comment', 'edit', 'admin', 'owner'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  view: 'Can view',
  comment: 'Can comment',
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
