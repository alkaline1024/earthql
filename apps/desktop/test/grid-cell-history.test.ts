import { expect, it } from 'vitest';
import { cancelCellEdit, cellEditStep, recordCellEdit, type CellEditHistory } from '../src/renderer/src/grid-cell-history';

const edited = (value: string) => ({
  rows: { '["1"]': { key: [{ column: 'id', value: '1' }], changes: [{ column: 'name', original: 'old', value }] } },
});

it('treats a typing session as a single cell edit and provides the full value for redo', () => {
  const history: CellEditHistory = { undo: [], redo: [] };
  const group = {};
  const first = edited('a');
  const finished = edited('apple');
  recordCellEdit(history, undefined, first, group);
  recordCellEdit(history, first, finished, group);
  expect(history.undo).toHaveLength(1);
  const step = cellEditStep(history, 'undo', finished);
  expect(step).toMatchObject({ before: undefined, after: finished });
  history.redo.push(history.undo.pop()!);
  expect(cellEditStep(history, 'redo', undefined)?.after).toBe(finished);
});

it('cancels only the active typing session and rejects a stale snapshot', () => {
  const history: CellEditHistory = { undo: [], redo: [] };
  const first = edited('first');
  const second = edited('second');
  recordCellEdit(history, undefined, first);
  const group = {};
  recordCellEdit(history, first, second, group);
  expect(cancelCellEdit(history, edited('another'), group)).toBeUndefined();
  expect(cancelCellEdit(history, second, group)?.before).toBe(first);
  expect(cellEditStep(history, 'undo', first)?.before).toBeUndefined();
});
