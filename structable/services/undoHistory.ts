/**
 * Undo / redo of the user's own edits (Ctrl+Z, Ctrl+Y). Each step knows how to take its edit back and how to make
 * it again, as new edits (queued, synced, in the history like any other): an undo never rewrites the past, so
 * edits other people made meanwhile stay, and a cell somebody else changed since is merged like any text edit.
 */
export type UndoStep = { label: string; undo: () => void; redo: () => void };

const MAX_STEPS = 200;

export type UndoHistory = {
  /** Record an edit (inside `group`: part of that one step; while undoing / redoing: ignored). */
  push: (step: UndoStep) => void;
  /** Everything `run` records becomes one step (a paste into many cells, a move of several nodes). */
  group: (label: string, run: () => void) => void;
  /** Forget a step (e.g. undone from its own message's Undo button). */
  forget: (step: UndoStep) => void;
  /** Take the last edit back; its label, or null when there is nothing to undo. */
  undo: () => string | null;
  /** Make the last undone edit again; its label, or null. */
  redo: () => string | null;
  /** The last step pushed (to `forget` it later). */
  last: () => UndoStep | undefined;
};

export function createUndoHistory(): UndoHistory {
  let done: UndoStep[] = [];
  let undone: UndoStep[] = [];
  let grouped: UndoStep[] | null = null;
  let replaying = false;

  const push = (step: UndoStep) => {
    if (replaying) return;
    if (grouped) {
      grouped.push(step);
      return;
    }
    done.push(step);
    if (done.length > MAX_STEPS) done = done.slice(-MAX_STEPS);
    undone = [];
  };

  const group = (label: string, run: () => void) => {
    if (grouped || replaying) {
      run();
      return;
    }
    const steps: UndoStep[] = [];
    grouped = steps;
    try {
      run();
    } finally {
      grouped = null;
    }
    if (steps.length === 1) push({ ...steps[0], label });
    else if (steps.length > 1) {
      push({
        label,
        undo: () => [...steps].reverse().forEach((step) => step.undo()),
        redo: () => steps.forEach((step) => step.redo()),
      });
    }
  };

  const replay = (from: UndoStep[], to: UndoStep[], direction: 'undo' | 'redo'): string | null => {
    const step = from.pop();
    if (!step) return null;
    replaying = true;
    try {
      step[direction]();
    } finally {
      replaying = false;
    }
    to.push(step);
    return step.label;
  };

  return {
    push,
    group,
    forget: (step) => {
      done = done.filter((candidate) => candidate !== step);
      undone = undone.filter((candidate) => candidate !== step);
    },
    undo: () => replay(done, undone, 'undo'),
    redo: () => replay(undone, done, 'redo'),
    last: () => done[done.length - 1],
  };
}
