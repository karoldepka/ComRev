'use client';

import type { ComponentType, MouseEvent } from 'react';
import { ArrowDown, ArrowUp, Check, CornerDownRight, Focus, IndentDecrease, IndentIncrease, Pencil, Plus } from 'lucide-react';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { SHORTCUT_HINTS } from './outliner';

export type OutlinerToolbarAction =
  | 'add-sibling' | 'add-child' | 'indent' | 'outdent' | 'move-up' | 'move-down' | 'zoom-in' | 'edit' | 'done';

type Props = {
  /** Which actions apply to the current row (others render disabled). */
  enabled: Partial<Record<OutlinerToolbarAction, boolean>>;
  editing: boolean;
  onAction: (action: OutlinerToolbarAction) => void;
};

type ButtonSpec = { action: OutlinerToolbarAction; label: string; hint?: string; Icon: ComponentType<{ size?: number }> };

const BUTTONS: ButtonSpec[] = [
  { action: 'add-sibling', label: 'Add sibling', hint: SHORTCUT_HINTS.addSibling, Icon: Plus },
  { action: 'add-child', label: 'Add child', hint: SHORTCUT_HINTS.addChild, Icon: CornerDownRight },
  { action: 'outdent', label: 'Outdent', hint: SHORTCUT_HINTS.outdent, Icon: IndentDecrease },
  { action: 'indent', label: 'Indent', hint: SHORTCUT_HINTS.indent, Icon: IndentIncrease },
  { action: 'move-up', label: 'Move up', hint: SHORTCUT_HINTS.moveUp, Icon: ArrowUp },
  { action: 'move-down', label: 'Move down', hint: SHORTCUT_HINTS.moveDown, Icon: ArrowDown },
  { action: 'zoom-in', label: 'Zoom in', hint: SHORTCUT_HINTS.zoomIn, Icon: Focus },
];

/** Keep focus (and the on-screen keyboard) where it is: tapping a button must not blur the cell editor. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Touch-screen outliner commands for the row under the cursor (keyboard users have shortcuts). */
export default function OutlinerToolbar({ enabled, editing, onAction }: Props) {
  useKeyboardInset();
  const editButton: ButtonSpec = editing
    ? { action: 'done', label: 'Done', Icon: Check }
    : { action: 'edit', label: 'Edit name', Icon: Pencil };

  return (
    <div className="outliner-toolbar" role="toolbar" aria-label="Outline">
      {[...BUTTONS, editButton].map(({ action, label, hint, Icon }) => (
        <button
          key={action}
          type="button"
          className="outliner-toolbar-button"
          aria-label={label}
          title={hint ? `${label} (${hint})` : label}
          disabled={action !== 'done' && !enabled[action]}
          onMouseDown={keepFocus}
          onClick={() => onAction(action)}
        >
          <Icon size={20} />
        </button>
      ))}
    </div>
  );
}
