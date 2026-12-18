'use client';

import { useState } from 'react';
import ClassChips from './ClassChips';
import ItemPicker, { type PickerItem } from './ItemPicker';

type Props = {
  classIds: string[];
  classes: PickerItem[];
  onChange: (classIds: string[]) => void;
};

/** A reference column's allowed classes: chips, and a searchable picker to choose them. */
export default function ReferenceClassesField({ classIds, classes, onChange }: Props) {
  const [pickerAnchor, setPickerAnchor] = useState<{ top: number; left: number } | null>(null);
  return (
    <div className="dialog-field">
      <span className="dialog-label">
        Only nodes of classes
        <span className="dialog-hint"> — subclasses included; none picked = any node</span>
      </span>
      <ClassChips
        classIds={classIds}
        classChoices={classes}
        onRemove={(classId) => onChange(classIds.filter((id) => id !== classId))}
        onChoose={setPickerAnchor}
      />
      {pickerAnchor && (
        <ItemPicker
          title="Only nodes of classes"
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
