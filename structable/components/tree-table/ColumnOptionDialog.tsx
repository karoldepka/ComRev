'use client';

import ColorRulesDialog from '../ColorRulesDialog';
import NumberFormatDialog from '../NumberFormatDialog';
import type { RuleSample } from '../../services/validation';
import type { UndoHistory } from '../../services/undoHistory';
import { columnColorsText, type ColumnColors } from '../../services/viewColors';
import { COLUMN_OPTION_WORDS, type ColumnOptionKey } from '../../services/viewColumnOptions';
import { numberFormatText, type NumberFormat } from '../../services/viewFormats';

/** A view's setting of one column being edited (services/viewColumnOptions.ts). */
export type ColumnOptionEditor = { key: ColumnOptionKey; columnId: string };

type Props = {
  editor: ColumnOptionEditor;
  /** The column's name, as shown. */
  columnTitle: string;
  columnColors: ReadonlyMap<string, ColumnColors>;
  numberFormats: ReadonlyMap<string, NumberFormat>;
  /** The column's loaded cells, for the previews. */
  samples: RuleSample[];
  /** Sets the setting (null removes it): the current callback, also when undone later. */
  onChange: (key: ColumnOptionKey, columnId: string, text: string | null) => void;
  undoHistory: UndoHistory;
  onClose: () => void;
};

/** The editor of a column's setting in a view (its colors, its number format); a save is one undoable change. */
export default function ColumnOptionDialog({ editor, columnTitle, columnColors, numberFormats, samples, onChange, undoHistory, onClose }: Props) {
  const { key, columnId } = editor;
  const targetLabel = `column "${columnTitle}"`;
  const save = (before: string | null, after: string | null) => {
    if (before === after) return;
    const apply = (text: string | null) => onChange(key, columnId, text);
    apply(after);
    undoHistory.push({
      label: `${after ? 'Set' : 'Remove'} ${COLUMN_OPTION_WORDS[key]} of column "${columnTitle}"`,
      undo: () => apply(before),
      redo: () => apply(after),
    });
  };

  if (key === 'column_colors') {
    const initialColors = columnColors.get(columnId) ?? { rules: [] };
    return (
      <ColorRulesDialog
        targetLabel={targetLabel}
        initialColors={initialColors}
        samples={samples}
        onSave={(colors) => save(columnColorsText(initialColors), columnColorsText(colors))}
        onClose={onClose}
      />
    );
  }
  const initialFormat = numberFormats.get(columnId);
  return (
    <NumberFormatDialog
      targetLabel={targetLabel}
      initialFormat={initialFormat}
      values={samples.map((sample) => sample.value)}
      onSave={(format) => save(numberFormatText(initialFormat ?? null), numberFormatText(format))}
      onClose={onClose}
    />
  );
}
