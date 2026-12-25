'use client';

import { useState } from 'react';
import ClassChips from './ClassChips';
import ItemPicker, { type PickerItem } from './ItemPicker';

type Props = {
  label: string;
  /** Shown after the label, e.g. what choosing none means. */
  hint?: string;
  classIds: string[];
  classes: PickerItem[];
  onChange: (classIds: string[]) => void;
};

/** Some classes of a column (which nodes it may refer to, which classes it is an attribute of): chips, and a searchable picker. */
export default function ClassesField({ label, hint, classIds, classes, onChange }: Props) {
  const [pickerAnchor, setPickerAnchor] = useState<{ top: number; left: number } | null>(null);
  return (
    <div className="dialog-field">
      <span className="dialog-label">
        {label}
        {hint && <span className="dialog-hint"> — {hint}</span>}
      </span>
      <ClassChips
        classIds={classIds}
        classChoices={classes}
        onRemove={(classId) => onChange(classIds.filter((id) => id !== classId))}
        onChoose={setPickerAnchor}
      />
      {pickerAnchor && (
        <ItemPicker
          title={label}
          items={classes}
          selectedIds={classIds}
          anchor={pickerAnchor}
          onConfirm={(ids) => { onChange(ids); setPickerAnchor(null); }}
          onClose={() => setPickerAnchor(null)}
        />
      )}
    </div>
  );
}
