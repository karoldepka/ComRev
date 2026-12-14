/**
 * Human-readable ids (a power user's own column id): letters (either case, e.g. isAbstract), digits and `_` only
 * (`__` joins a column and its sub-column, e.g. stars_diff__7d). Any other character becomes `_`.
 */
export function idCharsOf(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, '_');
}

/** A readable id suggested from a name, in lower case: "... of edits / Auto-approve" → "of_edits_auto_approve". */
export function idFromName(name: string): string {
  return idCharsOf(name.trim().toLowerCase()).replace(/_+/g, '_').replace(/^_|_$/g, '');
}
