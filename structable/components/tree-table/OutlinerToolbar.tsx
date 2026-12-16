'use client';

import type { ComponentType, MouseEvent } from 'react';
import { ArrowDown, ArrowUp, Bold, Check, CircleCheck, CornerDownRight, Focus, Highlighter, IndentDecrease, IndentIncrease, Italic, Pencil, Plus, Redo2, Sparkles, Strikethrough, ThumbsDown, ThumbsUp, TriangleAlert, Underline, Undo2 } from 'lucide-react';
import { SHORTCUT_HINTS } from './outliner';
import { toggleFormat, type ExtraFormat } from '../../utils/richText';
import { TEXT_STYLES, textStyleShortcut, toggleTextStyle, type TextStyle } from '../../utils/textStyles';

export type OutlinerToolbarAction =
  | 'add-sibling' | 'add-child' | 'indent' | 'outdent' | 'move-up' | 'move-down' | 'zoom-in' | 'toggle-complete' | 'undo' | 'redo' | 'edit' | 'done';

type Props = {
  /** Which actions apply to the current row (others render disabled). */
  enabled: Partial<Record<OutlinerToolbarAction, boolean>>;
  editing: boolean;
  completionLabel: string;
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
  { action: 'toggle-complete', label: 'Mark complete', hint: SHORTCUT_HINTS.toggleDone, Icon: CircleCheck },
  { action: 'undo', label: 'Undo', hint: SHORTCUT_HINTS.undo, Icon: Undo2 },
  { action: 'redo', label: 'Redo', hint: SHORTCUT_HINTS.redo, Icon: Redo2 },
];

/** Keep focus (and the on-screen keyboard) where it is: tapping a button must not blur the cell editor. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Not needed mid-edit: while editing, their places go to formatting. */
const HIDDEN_WHILE_EDITING = new Set<OutlinerToolbarAction>(['move-up', 'move-down', 'zoom-in', 'undo', 'redo']);

type FormatSpec = { command: 'bold' | 'italic' | 'underline' | ExtraFormat; label: string; hint: string; Icon: ComponentType<{ size?: number }> };

/** Formatting for the text being edited (the same as its shortcuts in the editor). */
const FORMATS: FormatSpec[] = [
  { command: 'bold', label: 'Bold', hint: 'Ctrl+B', Icon: Bold },
  { command: 'italic', label: 'Italic', hint: 'Ctrl+I', Icon: Italic },
  { command: 'underline', label: 'Underline', hint: 'Ctrl+U', Icon: Underline },
  { command: 'strike', label: 'Strikethrough', hint: 'Ctrl+Shift+X', Icon: Strikethrough },
  { command: 'highlight', label: 'Highlight', hint: 'Ctrl+Shift+H', Icon: Highlighter },
];

const STYLE_ICONS: Record<TextStyle, FormatSpec['Icon']> = {
  positive: ThumbsUp, fancy: Sparkles, warning: TriangleAlert, negative: ThumbsDown,
};

/** Applies to the selection in the focused cell editor (the toolbar never takes focus). */
// execCommand is the only cross-browser way to toggle bold / italic / underline in a contentEditable selection.
const applyFormat = (command: FormatSpec['command']) => {
  if (command === 'strike' || command === 'highlight') toggleFormat(command);
  else document.execCommand(command);
};

function ToolbarButton({ label, hint, Icon, disabled, onPress }: {
  label: string; hint?: string; Icon: ComponentType<{ size?: number }>; disabled?: boolean; onPress: () => void;
}) {
  return (
    <button
      type="button"
      className="outliner-toolbar-button"
      aria-label={label}
      title={hint ? `${label} (${hint})` : label}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={onPress}
    >
      <Icon size={20} />
    </button>
  );
}

/** Touch-screen outliner commands for the row under the cursor (keyboard users have shortcuts); formatting while editing. */
export default function OutlinerToolbar({ enabled, editing, completionLabel, onAction }: Props) {
  const editButton: ButtonSpec = editing
    ? { action: 'done', label: 'Done', Icon: Check }
    : { action: 'edit', label: 'Edit name', Icon: Pencil };
  const outline = BUTTONS.filter(({ action }) => !editing || !HIDDEN_WHILE_EDITING.has(action));
  const actionButton = ({ action, label, hint, Icon }: ButtonSpec) => {
    const accessibleLabel = action === 'toggle-complete' ? completionLabel : label;
    return (
      <ToolbarButton
        key={action}
        label={accessibleLabel}
        hint={hint}
        Icon={Icon}
        disabled={action !== 'done' && !enabled[action]}
        onPress={() => onAction(action)}
      />
    );
  };

  return (
    <div className="outliner-toolbar" role="toolbar" aria-label="Outline">
      {outline.map(actionButton)}
      {editing && FORMATS.map(({ command, label, hint, Icon }) => (
        <ToolbarButton key={command} label={label} hint={hint} Icon={Icon} onPress={() => applyFormat(command)} />
      ))}
      {editing && TEXT_STYLES.map((style) => (
        <ToolbarButton
          key={style.name}
          label={`${style.label} text`}
          hint={textStyleShortcut(style)}
          Icon={STYLE_ICONS[style.name]}
          onPress={() => toggleTextStyle(style.name)}
        />
      ))}
      {actionButton(editButton)}
    </div>
  );
}
