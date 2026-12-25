'use client';

import { Grid3x3, Layers, Magnet, SlidersHorizontal } from 'lucide-react';
import SearchableSelect from '../ui/SearchableSelect';

/** Figma's frame presets: artboards of common screens and pages. */
export const FRAME_PRESETS = [
  { value: 'desktop', label: 'Desktop 1440 × 1024', width: 1440, height: 1024 },
  { value: 'laptop', label: 'Laptop 1280 × 832', width: 1280, height: 832 },
  { value: 'tablet', label: 'Tablet 768 × 1024', width: 768, height: 1024 },
  { value: 'phone', label: 'Phone 390 × 844', width: 390, height: 844 },
  { value: 'slide', label: 'Slide 1920 × 1080', width: 1920, height: 1080 },
  { value: 'a4', label: 'A4 595 × 842', width: 595, height: 842 },
  { value: 'square', label: 'Social post 1080 × 1080', width: 1080, height: 1080 },
] as const;
export type FramePreset = (typeof FRAME_PRESETS)[number];

type Props = {
  layersOpen: boolean;
  designOpen: boolean;
  grid: boolean;
  snap: boolean;
  onToggleLayers: () => void;
  onToggleDesign: () => void;
  onToggleGrid: () => void;
  onToggleSnap: () => void;
  onAddFrame: (preset: FramePreset) => void;
};

function Toggle({ on, label, shortcut, onClick, children }: { on: boolean; label: string; shortcut?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className={['board-tool', on ? 'is-on' : ''].filter(Boolean).join(' ')} aria-pressed={on} title={shortcut ? `${label} (${shortcut})` : label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** The board's design tools, top right of the canvas: panels, grid, snapping, frames. */
export default function BoardTools(props: Props) {
  return (
    <div className="board-tools">
      <SearchableSelect
        label="Add a frame"
        value=""
        placeholder="Frame…"
        options={FRAME_PRESETS.map(({ value, label }) => ({ value, label }))}
        onChange={(value) => {
          const preset = FRAME_PRESETS.find((candidate) => candidate.value === value);
          if (preset) props.onAddFrame(preset);
        }}
      />
      <Toggle on={props.grid} label="Grid" shortcut="Ctrl+'" onClick={props.onToggleGrid}><Grid3x3 size={16} /></Toggle>
      <Toggle on={props.snap} label="Snap to objects" shortcut="Alt+S" onClick={props.onToggleSnap}><Magnet size={16} /></Toggle>
      <Toggle on={props.layersOpen} label="Layers" shortcut="Alt+1" onClick={props.onToggleLayers}><Layers size={16} /></Toggle>
      <Toggle on={props.designOpen} label="Design" shortcut="Alt+8" onClick={props.onToggleDesign}><SlidersHorizontal size={16} /></Toggle>
    </div>
  );
}
