/**
 * Tree-outliner keyboard model: add a child or sibling node straight from the keyboard.
 *
 *   Tab                    new child of the current row (inline: start typing its Full Name)
 *   Ctrl/Cmd+Alt+Enter     new child of the selected row(s)
 *   Ctrl/Cmd+Enter         new sibling below the current row
 *   …+Shift                same, through the Add-row dialog (similar-name warning, custom id)
 *
 * Alt+Enter alone is NOT an add shortcut — it stays the cell/node context menu.
 */

/** Where a new row goes: under these parents, optionally right after a sibling. */
export type RowRelation = {
  parentIds: string[];
  afterSiblingId?: string | null;
};

export type AddNodeKind = 'child' | 'sibling';

export type AddNodeShortcut = {
  kind: AddNodeKind;
  /** Open the Add-row dialog instead of creating the node inline. */
  viaDialog: boolean;
};

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

export const ADD_CHILD_SHORTCUT_HINT = 'Tab or Ctrl+Alt+Enter (with Shift: dialog)';
export const ADD_SIBLING_SHORTCUT_HINT = 'Ctrl+Enter (with Shift: dialog)';

export function addNodeShortcut(e: KeyLike): AddNodeShortcut | null {
  const modifier = e.ctrlKey || e.metaKey;
  if (e.key === 'Tab') {
    return !modifier && !e.altKey && !e.shiftKey ? { kind: 'child', viaDialog: false } : null;
  }
  if (e.key !== 'Enter' || !modifier) return null;
  return { kind: e.altKey ? 'child' : 'sibling', viaDialog: e.shiftKey };
}

export const ROOT_RELATION: RowRelation = { parentIds: [] };

export function childRelation(parentIds: string[]): RowRelation {
  return { parentIds: [...new Set(parentIds)].filter(Boolean) };
}

export function siblingRelation(rowId: string, parentId: string | null | undefined): RowRelation {
  return { parentIds: parentId ? [parentId] : [], afterSiblingId: rowId };
}
