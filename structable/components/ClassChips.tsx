'use client';

import type { RefObject } from 'react';
import type { PickerItem } from './ItemPicker';
import { coloredStyle } from '../services/themeColors';

type Props = {
  classIds: string[];
  classChoices: PickerItem[];
  onRemove: (classId: string) => void;
  /** Opens the class picker under the button. */
  onChoose: (anchor: { top: number; left: number }) => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
};

/** Chosen classes as colored chips (× removes one) and a button that opens the class picker. */
export default function ClassChips({ classIds, classChoices, onRemove, onChoose, buttonRef }: Props) {
  const choiceById = new Map(classChoices.map((choice) => [choice.id, choice]));
  return (
    <div className="dialog-class-chips">
      {classIds.map((classId) => {
        const choice = choiceById.get(classId);
        const label = choice?.label ?? classId;
        return (
          <span key={classId} className="row-class-chip" style={coloredStyle(choice?.color)}>
            {label}
            <button type="button" className="dialog-class-chip-remove" aria-label={`Remove ${label}`} onClick={() => onRemove(classId)}>
              ×
            </button>
          </span>
        );
      })}
      <button
        type="button"
        ref={buttonRef}
        className="dialog-btn-secondary dialog-class-choose"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onChoose({ top: rect.bottom + 4, left: rect.left });
        }}
      >
        {classIds.length > 0 ? 'Change…' : 'Choose classes…'}
      </button>
    </div>
  );
}
