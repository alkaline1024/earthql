import { addCursorAbove, addCursorBelow, redoSelection, simplifySelection, undoSelection } from '@codemirror/commands';
import { SearchCursor, selectNextOccurrence } from '@codemirror/search';
import { EditorSelection, EditorState, Prec, type Extension, type StateCommand } from '@codemirror/state';
import { drawSelection, EditorView, keymap, rectangularSelection } from '@codemirror/view';

/** Select every occurrence of the primary selection (or the word at the caret). */
export const selectAllOccurrences: StateCommand = ({ state, dispatch }) => {
  const main = state.selection.main;
  const selected = main.empty ? state.wordAt(main.head) : main;
  if (!selected) return false;
  const word = state.wordAt(selected.from);
  const wholeWord = word?.from === selected.from && word.to === selected.to;
  const cursor = new SearchCursor(state.doc, state.sliceDoc(selected.from, selected.to));
  const ranges = [];
  let mainIndex = 0;
  for (const match of cursor) {
    if (wholeWord) {
      const candidate = state.wordAt(match.from);
      if (candidate?.from !== match.from || candidate.to !== match.to) continue;
    }
    if (match.from === selected.from) mainIndex = ranges.length;
    ranges.push(EditorSelection.range(match.from, match.to));
  }
  if (!ranges.length) return false;
  dispatch(state.update({ selection: EditorSelection.create(ranges, mainIndex), userEvent: 'select.search.matches' }));
  return true;
};

/** Put a caret at the end of each selected line, including the current line. */
export const selectLineEnds: StateCommand = ({ state, dispatch }) => {
  const ends = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.empty ? range.to : range.to - 1).number;
    for (let line = first; line <= last; line++) ends.add(state.doc.line(line).to);
  }
  const ranges = [...ends].map((end) => EditorSelection.cursor(end));
  dispatch(state.update({ selection: EditorSelection.create(ranges, ranges.length - 1), userEvent: 'select' }));
  return true;
};

/** Common multi-caret behavior for every CodeMirror text editor. */
export const multiCursor: Extension = [
  EditorState.allowMultipleSelections.of(true),
  drawSelection(),
  // Option-click adds or removes a caret. Command-click is used for SQL table links.
  EditorView.clickAddsSelectionRange.of((event) => event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey),
  rectangularSelection({ eventFilter: (event) => event.button === 0 && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey }),
  Prec.high(keymap.of([
    { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
    { key: 'Mod-Shift-l', run: selectAllOccurrences, preventDefault: true },
    { key: 'Mod-Alt-ArrowUp', run: addCursorAbove, preventDefault: true },
    { key: 'Mod-Alt-ArrowDown', run: addCursorBelow, preventDefault: true },
    { key: 'Alt-Shift-i', run: selectLineEnds, preventDefault: true },
    { key: 'Mod-u', run: undoSelection, preventDefault: true },
    { key: 'Mod-Shift-u', run: redoSelection, preventDefault: true },
    { key: 'Escape', run: (view) => view.state.selection.ranges.length > 1 && simplifySelection(view) },
  ])),
];
