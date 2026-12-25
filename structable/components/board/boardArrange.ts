import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

/** Figma's align and distribute, for several selected objects. */
export type Arrangement = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'spread-x' | 'spread-y';

export type Shift = { dx: number; dy: number };

/** What moves as one: a group (its outermost) or a single object, with the box around it. */
type Unit = { ids: string[]; left: number; top: number; right: number; bottom: number };

function unitsOf(selected: readonly ExcalidrawElement[]): Unit[] {
  const units = new Map<string, Unit>();
  for (const element of selected) {
    const key = element.groupIds.at(-1) ?? element.id;
    const unit = units.get(key) ?? { ids: [], left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    unit.ids.push(element.id);
    unit.left = Math.min(unit.left, element.x);
    unit.top = Math.min(unit.top, element.y);
    unit.right = Math.max(unit.right, element.x + element.width);
    unit.bottom = Math.max(unit.bottom, element.y + element.height);
    units.set(key, unit);
  }
  return [...units.values()];
}

/** Where each unit goes along one axis when aligned to the common box. */
function alignedShift(unit: Unit, all: Unit[], how: Arrangement): Shift {
  const left = Math.min(...all.map((candidate) => candidate.left));
  const right = Math.max(...all.map((candidate) => candidate.right));
  const top = Math.min(...all.map((candidate) => candidate.top));
  const bottom = Math.max(...all.map((candidate) => candidate.bottom));
  switch (how) {
    case 'left': return { dx: left - unit.left, dy: 0 };
    case 'right': return { dx: right - unit.right, dy: 0 };
    case 'center': return { dx: (left + right) / 2 - (unit.left + unit.right) / 2, dy: 0 };
    case 'top': return { dx: 0, dy: top - unit.top };
    case 'bottom': return { dx: 0, dy: bottom - unit.bottom };
    case 'middle': return { dx: 0, dy: (top + bottom) / 2 - (unit.top + unit.bottom) / 2 };
    default: return { dx: 0, dy: 0 };
  }
}

/** Equal gaps between the units, the first and last staying where they are. */
function spreadShifts(units: Unit[], horizontal: boolean): Map<Unit, Shift> {
  const start = (unit: Unit) => (horizontal ? unit.left : unit.top);
  const size = (unit: Unit) => (horizontal ? unit.right - unit.left : unit.bottom - unit.top);
  const ordered = [...units].sort((first, second) => start(first) - start(second));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const span = start(last) + size(last) - start(first);
  const gap = (span - ordered.reduce((sum, unit) => sum + size(unit), 0)) / (ordered.length - 1);
  const shifts = new Map<Unit, Shift>();
  let next = start(first);
  for (const unit of ordered) {
    const delta = next - start(unit);
    shifts.set(unit, horizontal ? { dx: delta, dy: 0 } : { dx: 0, dy: delta });
    next += size(unit) + gap;
  }
  return shifts;
}

/** How far each selected object moves (by its id); groups move together. Nothing for fewer than two (three to spread). */
export function arrangeShifts(selected: readonly ExcalidrawElement[], how: Arrangement): Map<string, Shift> {
  const units = unitsOf(selected);
  const spreading = how === 'spread-x' || how === 'spread-y';
  if (units.length < (spreading ? 3 : 2)) return new Map();
  const unitShifts = spreading
    ? spreadShifts(units, how === 'spread-x')
    : new Map(units.map((unit) => [unit, alignedShift(unit, units, how)]));
  const shifts = new Map<string, Shift>();
  for (const [unit, shift] of unitShifts) {
    if (shift.dx === 0 && shift.dy === 0) continue;
    for (const id of unit.ids) shifts.set(id, shift);
  }
  return shifts;
}

/** The shifts extended to what belongs to a moved object: the text inside it and, for a frame, what it holds. */
export function withBelongings(shifts: Map<string, Shift>, elements: readonly ExcalidrawElement[]): Map<string, Shift> {
  const all = new Map(shifts);
  for (const element of elements) {
    if (all.has(element.id)) continue;
    const owner = (element.type === 'text' ? element.containerId : null) ?? element.frameId;
    const shift = owner ? shifts.get(owner) : undefined;
    if (shift) all.set(element.id, shift);
  }
  return all;
}
