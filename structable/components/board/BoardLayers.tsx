'use client';

import { useMemo, useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import SearchField from '../SearchField';
import ClosestNote from '../ClosestNote';
import { named, searchList } from '../../utils/listSearch';
import { BORDER_ELEMENT_ID, elementName } from './boardElements';

type Props = {
  elements: readonly ExcalidrawElement[];
  selectedIds: ReadonlySet<string>;
  onSelect: (elementId: string, add: boolean) => void;
  onRename: (elementId: string, name: string) => void;
  onToggleLock: (elementId: string) => void;
  /** How many comments and notes an object has (shown beside it, as Figma's comment pins). */
  remarkCount: (elementId: string) => number;
};

const KIND_ICONS: Record<string, string> = {
  rectangle: '▭', ellipse: '◯', diamond: '◇', arrow: '→', line: '／', freedraw: '✎', text: 'T', frame: '#', embeddable: '▦', image: '🖼',
};

/** The board's objects as Figma lists them: topmost first, searchable; select, rename, lock. Texts inside shapes go with their shape. */
export default function BoardLayers({ elements, selectedIds, onSelect, onRename, onToggleLock, remarkCount }: Props) {
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const layers = useMemo(() => elements
    .filter((element) => !element.isDeleted && element.id !== BORDER_ELEMENT_ID && !(element.type === 'text' && element.containerId))
    .map((element) => ({ element, name: elementName(element) }))
    .reverse(), [elements]);
  const { items: shown, closest } = searchList(layers, query, (layer) => named(layer.name));

  return (
    <aside className="board-panel board-layers" aria-label="Layers">
      <h2 className="board-panel-title">Layers <span className="board-panel-count">{layers.length}</span></h2>
      <SearchField value={query} onChange={setQuery} placeholder="Find a layer…" label="Find a layer" onSubmit={() => { if (shown[0]) onSelect(shown[0].element.id, false); }} />
      <ClosestNote query={query} closest={closest} />
      <ul className="board-layer-list">
        {shown.map(({ element, name }) => (
          <li key={element.id} className={['board-layer', selectedIds.has(element.id) ? 'is-selected' : ''].filter(Boolean).join(' ')}>
            <span className="board-layer-kind" aria-hidden>{KIND_ICONS[element.type] ?? '•'}</span>
            {renaming === element.id ? (
              <input
                className="board-layer-rename"
                defaultValue={name}
                autoFocus
                aria-label="Layer name"
                onBlur={(event) => { onRename(element.id, event.currentTarget.value); setRenaming(null); }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <button
                type="button"
                className="board-layer-name"
                title={element.type === 'text' ? 'A text is named by what it says' : 'Double-click to rename'}
                onClick={(event) => onSelect(element.id, event.shiftKey || event.metaKey || event.ctrlKey)}
                onDoubleClick={() => { if (element.type !== 'text') setRenaming(element.id); }}
              >
                {name}
              </button>
            )}
            {remarkCount(element.id) > 0 && <span className="board-layer-remarks" title="Comments and notes">💬{remarkCount(element.id)}</span>}
            <button type="button" className="board-layer-lock" title={element.locked ? 'Unlock' : 'Lock (no moving or selecting on the board)'} aria-label={element.locked ? 'Unlock' : 'Lock'} onClick={() => onToggleLock(element.id)}>
              {element.locked ? <Lock size={13} /> : <LockOpen size={13} className="board-layer-unlocked" />}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="board-panel-empty">{layers.length === 0 ? 'Nothing drawn yet' : 'No layer matches'}</li>}
      </ul>
    </aside>
  );
}
