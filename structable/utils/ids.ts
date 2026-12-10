/**
 * Human-readable ids (a power user's own column id): lowercase letters, digits and `_` only (`__` joins a column
 * and its sub-column, e.g. stars_diff__7d). Any other character becomes `_`, so "Auto-approve" → "auto_approve".
 */
export function idCharsOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/** A readable id suggested from a name: "... of edits / Auto-approve" → "of_edits_auto_approve". */
export function idFromName(name: string): string {
  return idCharsOf(name.trim()).replace(/_+/g, '_').replace(/^_|_$/g, '');
}
