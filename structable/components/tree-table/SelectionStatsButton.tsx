'use client';

import { useEffect, useRef, useState } from 'react';
import { useBehaviorSubject } from '../../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$, updateSetting } from '../../services/settings';
import { STAT_KINDS, STAT_LABELS, type StatKind } from './selectionStats';

export type SelectionSummary = {
  /** One line for the bar (cut off with … when long). */
  text: string;
  /** The same, one part per line, for the panel. */
  lines: string[];
};

/**
 * The bottom bar's stats of the selection (as in Google Sheets). A click opens a panel with every line in full,
 * and which stats to show (a setting, kept on this device).
 */
export default function SelectionStatsButton({ summary }: { summary: SelectionSummary }) {
  const [open, setOpen] = useState(false);
  const { selectionStats: shown } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const toggle = (kind: StatKind, on: boolean) =>
    updateSetting('selectionStats', STAT_KINDS.filter((candidate) => (candidate === kind ? on : shown.includes(candidate))));

  return (
    <div
      className="selection-stats-root"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); }
      }}
    >
      <button
        type="button"
        className="selection-stats"
        aria-live="polite"
        aria-expanded={open}
        title={`${summary.lines.join('\n')}\n(click: all of it, and what to show)`}
        onClick={() => setOpen((was) => !was)}
      >
        {summary.text || 'Stats hidden'}
      </button>
      {open && (
        <div className="selection-stats-panel" role="dialog" aria-label="Selection stats">
          <ul className="selection-stats-lines">
            {summary.lines.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <fieldset className="selection-stats-kinds">
            <legend>Show</legend>
            {STAT_KINDS.map((kind) => (
              <label key={kind}>
                <input type="checkbox" checked={shown.includes(kind)} onChange={(event) => toggle(kind, event.target.checked)} />
                {STAT_LABELS[kind]}
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </div>
  );
}
