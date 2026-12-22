import { describe, expect, it } from 'vitest';
import { history, simplifySelection, undo, undoSelection } from '@codemirror/commands';
import { selectNextOccurrence } from '@codemirror/search';
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { multiCursor, selectAllOccurrences, selectLineEnds } from '../src/renderer/src/editor-multi-cursor';

function editor(doc: string, selection: EditorSelection = EditorSelection.single(0)) {
  let state = EditorState.create({ doc, selection, extensions: [multiCursor, history()] });
  return {
    get state() { return state; },
    run(command: StateCommand) {
      return command({ state, dispatch: (transaction) => { state = transaction.state; } });
    },
    type(text: string) {
      state = state.update(state.replaceSelection(text), { userEvent: 'input.type' }).state;
    },
    ranges() { return state.selection.ranges.map(({ from, to }) => [from, to]); },
  };
}

describe('text editor multi-cursor', () => {
  it('selects the word at the caret, adds the next matches and edits them together', () => {
    const view = editor('id, user_id, id, id', EditorSelection.single(1));
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.ranges()).toEqual([[0, 2]]);
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.ranges()).toEqual([[0, 2], [13, 15]]);
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.ranges()).toEqual([[0, 2], [13, 15], [17, 19]]);
    expect(view.run(selectNextOccurrence)).toBe(false);
    view.type('name');
    expect(view.state.doc.toString()).toBe('name, user_id, name, name');
    expect(view.run(undo)).toBe(true);
    expect(view.state.doc.toString()).toBe('id, user_id, id, id');
  });

  it('selects all whole-word occurrences directly from a caret or multiple selections', () => {
    const view = editor('id, user_id, id, id', EditorSelection.single(14));
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.run(selectAllOccurrences)).toBe(true);
    expect(view.ranges()).toEqual([[0, 2], [13, 15], [17, 19]]);
    expect(view.state.selection.main.from).toBe(13);
    expect(view.run(simplifySelection)).toBe(true);
    expect(view.ranges()).toEqual([[13, 15]]);
  });

  it('selects an exact arbitrary substring everywhere and supports undoing a selection', () => {
    const view = editor('a.b a.b a.b', EditorSelection.single(0, 3));
    expect(view.run(selectNextOccurrence)).toBe(true);
    expect(view.ranges()).toEqual([[0, 3], [4, 7]]);
    expect(view.run(undoSelection)).toBe(true);
    expect(view.ranges()).toEqual([[0, 3]]);
    expect(view.run(selectAllOccurrences)).toBe(true);
    expect(view.ranges()).toEqual([[0, 3], [4, 7], [8, 11]]);
  });

  it('places cursors at the ends of selected lines and inserts text at each', () => {
    const view = editor('one\ntwo\nthree\nfour', EditorSelection.single(0, 14));
    expect(view.run(selectLineEnds)).toBe(true);
    expect(view.ranges()).toEqual([[3, 3], [7, 7], [13, 13]]);
    view.type(',');
    expect(view.state.doc.toString()).toBe('one,\ntwo,\nthree,\nfour');
  });
});
