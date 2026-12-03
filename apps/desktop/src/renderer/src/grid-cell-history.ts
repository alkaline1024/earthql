import type { GridDraft } from './store';

type Draft = GridDraft | undefined;

interface CellEdit {
  before: Draft;
  after: Draft;
  group?: object;
}

export interface CellEditHistory {
  undo: CellEdit[];
  redo: CellEdit[];
}

export function recordCellEdit(history: CellEditHistory, before: Draft, after: Draft, group?: object): void {
  const last = history.undo.at(-1);
  if (last && last.after !== before) history.undo = [];
  if (last && group && last.group === group && last.after === before) {
    last.after = after;
  } else {
    history.undo.push({ before, after, group });
    if (history.undo.length > 100) history.undo.shift();
  }
  history.redo = [];
}

export function cellEditStep(history: CellEditHistory, direction: 'undo' | 'redo', current: Draft) {
  const step = history[direction].at(-1);
  if (!step || (direction === 'undo' ? step.after : step.before) !== current) return undefined;
  return step;
}

export function cancelCellEdit(history: CellEditHistory, current: Draft, group: object) {
  const step = cellEditStep(history, 'undo', current);
  if (step?.group !== group) return undefined;
  history.undo.pop();
  return step;
}
