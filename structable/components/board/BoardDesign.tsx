'use client';

import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween,
} from 'lucide-react';
import { elementName } from './boardElements';
import type { Arrangement } from './boardArrange';

/** What the panel edits, in Figma's terms (rotation in degrees, opacity in percent). */
export type DesignChange = Partial<{ x: number; y: number; width: number; height: number; rotation: number; opacity: number; rounded: boolean }>;

type Props = {
  selected: readonly ExcalidrawElement[];
  onChange: (elementId: string, change: DesignChange) => void;
  onArrange: (how: Arrangement) => void;
  /** Shown under a single object's design (its comments). */
  children?: React.ReactNode;
};

/** Figma's row of align and distribute buttons, in its order. */
const ARRANGEMENTS = [
  { how: 'left', label: 'Align left (Ctrl+Shift+←)', Icon: AlignStartVertical },
  { how: 'center', label: 'Align horizontal centers', Icon: AlignCenterVertical },
  { how: 'right', label: 'Align right (Ctrl+Shift+→)', Icon: AlignEndVertical },
  { how: 'top', label: 'Align top (Ctrl+Shift+↑)', Icon: AlignStartHorizontal },
  { how: 'middle', label: 'Align vertical centers', Icon: AlignCenterHorizontal },
  { how: 'bottom', label: 'Align bottom (Ctrl+Shift+↓)', Icon: AlignEndHorizontal },
  { how: 'spread-x', label: 'Space evenly across (3 or more)', Icon: AlignHorizontalSpaceBetween },
  { how: 'spread-y', label: 'Space evenly down (3 or more)', Icon: AlignVerticalSpaceBetween },
] as const;

function ArrangeButtons({ count, onArrange }: { count: number; onArrange: (how: Arrangement) => void }) {
  return (
    <div className="board-arrange" role="group" aria-label="Align and distribute">
      {ARRANGEMENTS.map(({ how, label, Icon }) => (
        <button
          key={how}
          type="button"
          className="board-tool"
          title={label}
          aria-label={label}
          disabled={count < (how.startsWith('spread') ? 3 : 2)}
          onClick={() => onArrange(how)}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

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

export default function BoardDesign({ selected, onChange, onArrange, children }: Props) {
  if (selected.length !== 1) {
    return (
      <aside className="board-panel board-design" aria-label="Design">
        <h2 className="board-panel-title">Design{selected.length > 1 && <span className="board-panel-count">{selected.length} selected</span>}</h2>
        {selected.length > 1
          ? <ArrangeButtons count={selected.length} onArrange={onArrange} />
          : <p className="board-panel-empty">Select an object to set its position, size and look exactly; select several to align them.</p>}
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
      {children}
    </aside>
  );
}
