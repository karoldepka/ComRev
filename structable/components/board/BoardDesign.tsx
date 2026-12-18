'use client';

import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { elementName } from './boardElements';

/** What the panel edits, in Figma's terms (rotation in degrees, opacity in percent). */
export type DesignChange = Partial<{ x: number; y: number; width: number; height: number; rotation: number; opacity: number; rounded: boolean }>;

type Props = {
  selected: readonly ExcalidrawElement[];
  onChange: (elementId: string, change: DesignChange) => void;
};

const ROUNDABLE = new Set(['rectangle', 'diamond', 'line', 'arrow', 'embeddable', 'image', 'frame']);

/** One number of the selected element: typed in, applied on Enter or when leaving the field (Escape: as it was). */
function NumberField({ label, value, unit, onCommit }: { label: string; value: number; unit?: string; onCommit: (value: number) => void }) {
  const shown = Math.round(value * 100) / 100;
  return (
    <label className="board-design-field">
      <span className="board-design-label">{label}</span>
      <input
        key={shown}
        type="number"
        className="board-design-input"
        defaultValue={shown}
        onBlur={(event) => {
          const next = Number(event.currentTarget.value);
          if (Number.isFinite(next) && next !== shown) onCommit(next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') { event.currentTarget.value = String(shown); event.currentTarget.blur(); }
        }}
      />
      {unit && <span className="board-design-unit">{unit}</span>}
    </label>
  );
}

/** Figma's Design panel for the selected object: exact position, size, rotation, opacity and corners. */
/** Lines, arrows and freehand drawings are sized by their points, so a plain width and height would distort them. */
const RESIZABLE = new Set(['rectangle', 'ellipse', 'diamond', 'frame', 'embeddable', 'image', 'text']);

export default function BoardDesign({ selected, onChange }: Props) {
  if (selected.length !== 1) {
    return (
      <aside className="board-panel board-design" aria-label="Design">
        <h2 className="board-panel-title">Design</h2>
        <p className="board-panel-empty">{selected.length === 0 ? 'Select an object to set its position, size and look exactly.' : `${selected.length} objects selected: align and distribute them in the board’s own panel.`}</p>
      </aside>
    );
  }
  const element = selected[0];
  const change = (patch: DesignChange) => onChange(element.id, patch);
  return (
    <aside className="board-panel board-design" aria-label="Design">
      <h2 className="board-panel-title" title={element.type}>{elementName(element)}</h2>
      <div className="board-design-grid">
        <NumberField label="X" value={element.x} onCommit={(x) => change({ x })} />
        <NumberField label="Y" value={element.y} onCommit={(y) => change({ y })} />
        {RESIZABLE.has(element.type) && (
          <>
            <NumberField label="W" value={element.width} onCommit={(width) => change({ width: Math.max(1, width) })} />
            <NumberField label="H" value={element.height} onCommit={(height) => change({ height: Math.max(1, height) })} />
          </>
        )}
        <NumberField label="↻" value={(element.angle * 180) / Math.PI} unit="°" onCommit={(rotation) => change({ rotation })} />
        <NumberField label="◐" value={element.opacity} unit="%" onCommit={(opacity) => change({ opacity: Math.min(100, Math.max(0, opacity)) })} />
      </div>
      {ROUNDABLE.has(element.type) && (
        <label className="board-design-check">
          <input type="checkbox" checked={Boolean(element.roundness)} onChange={(event) => change({ rounded: event.currentTarget.checked })} />
          Rounded corners
        </label>
      )}
    </aside>
  );
}
