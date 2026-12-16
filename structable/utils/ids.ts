import { customAlphabet } from 'nanoid';

/** A new random id: letters and digits only (no - or _: `__` joins a column and its sub-column), as sync_core makes them. */
export const newId: () => string = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 21);

/**
 * Human-readable ids (a power user's own column id): letters (either case, e.g. isAbstract), digits and `_` only
 * (`__` joins a column and its sub-column, e.g. stars_diff__7d). Any other character becomes `_`.
 */
export function idCharsOf(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, '_');
}

/** One word written in camel case (isAbstract): its capitals are meant. */
const CAMEL_CASE = /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/;

/**
 * A readable id suggested from a name: lower case ("... of edits / Auto-approve" → "of_edits_auto_approve"),
 * but a name that is itself in camel case stays as it is ("isAbstract").
 */
export function idFromName(name: string): string {
  const trimmed = name.trim();
  if (CAMEL_CASE.test(trimmed)) return trimmed;
  return idCharsOf(trimmed.toLowerCase()).replace(/_+/g, '_').replace(/^_|_$/g, '');
}
