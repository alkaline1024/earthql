import { useLayoutEffect, useRef, type RefObject } from 'react';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Prec, Text, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder, type ViewUpdate } from '@codemirror/view';
import { multiCursor } from '../editor-multi-cursor';

interface TextEditorProps {
  className?: string;
  editorRef?: RefObject<EditorView | null>;
  id?: string;
  rows?: number;
  maxLength?: number;
  value: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  ariaAutocomplete?: string;
  ariaControls?: string;
  ariaActiveDescendant?: string;
  autoFocus?: boolean;
  initialSelection?: 'start' | 'end' | 'all';
  inline?: boolean;
  onChange(value: string): void;
  onKeyDown?(event: KeyboardEvent, view: EditorView): boolean;
  onUpdate?(update: ViewUpdate): void;
  onFocus?(view: EditorView): void;
  onBlur?(): void;
  onCompositionStart?(): void;
  onCompositionEnd?(view: EditorView): void;
}

/** Controlled plain-text editor with the same selection behavior as the SQL editor. */
export function TextEditor(props: TextEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const config = useRef(new Compartment());
  const latest = useRef(props);
  latest.current = props;

  function configuration() {
    const { disabled, id, label, invalid, describedBy, ariaAutocomplete, ariaControls, ariaActiveDescendant, placeholder: hint } = latest.current;
    return [
      EditorState.readOnly.of(!!disabled),
      EditorView.editable.of(!disabled),
      EditorView.contentAttributes.of({
        ...(id ? { id } : {}),
        'aria-label': label,
        'aria-invalid': String(!!invalid),
        'aria-disabled': String(!!disabled),
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(ariaAutocomplete ? { 'aria-autocomplete': ariaAutocomplete } : {}),
        ...(ariaControls ? { 'aria-controls': ariaControls } : {}),
        ...(ariaActiveDescendant ? { 'aria-activedescendant': ariaActiveDescendant } : {}),
        spellcheck: 'false',
      }),
      ...(hint ? [placeholder(hint)] : []),
    ];
  }

  useLayoutEffect(() => {
    const { value, autoFocus, initialSelection, inline, disabled } = latest.current;
    const doc = Text.of(value.split(/\r\n?|\n/));
    const selection = initialSelection === 'all' ? EditorSelection.single(0, doc.length)
      : EditorSelection.single(initialSelection === 'end' ? doc.length : 0);
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc,
        selection,
        extensions: [
          multiCursor,
          history(),
          highlightSelectionMatches(),
          config.current.of(configuration()),
          EditorView.clipboardInputFilter.of((text, state) => {
            const limit = latest.current.maxLength;
            if (limit === undefined || state.selection.ranges.length !== 1) return text;
            const { from, to } = state.selection.main;
            return text.slice(0, Math.max(0, limit - state.doc.length + to - from));
          }),
          EditorState.transactionFilter.of((transaction) => {
            const limit = latest.current.maxLength;
            if (limit !== undefined && transaction.docChanged && transaction.newDoc.length > limit &&
                transaction.newDoc.length > transaction.startState.doc.length && transaction.annotation(Transaction.addToHistory) !== false) return [];
            return transaction;
          }),
          Prec.highest(EditorView.domEventHandlers({
            keydown: (event, view) => latest.current.onKeyDown?.(event, view) ?? false,
            focus: (_event, view) => { latest.current.onFocus?.(view); return false; },
            blur: () => { latest.current.onBlur?.(); return false; },
            compositionstart: () => { latest.current.onCompositionStart?.(); return false; },
            compositionend: (_event, view) => { latest.current.onCompositionEnd?.(view); return false; },
          })),
          keymap.of([
            ...defaultKeymap.filter((binding) => binding.key !== 'Escape' && binding.key !== 'Mod-Enter'),
            ...historyKeymap,
            ...(inline ? [] : searchKeymap),
          ]),
          ...(inline ? [] : [EditorView.lineWrapping]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const text = update.state.doc.toString();
              if (!update.state.doc.eq(update.state.toText(latest.current.value))) latest.current.onChange(text);
            }
            latest.current.onUpdate?.(update);
          }),
        ],
      }),
    });
    view.current = editor;
    if (latest.current.editorRef) latest.current.editorRef.current = editor;
    if (autoFocus && !disabled) editor.focus();
    return () => {
      editor.destroy();
      view.current = null;
      if (latest.current.editorRef) latest.current.editorRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const doc = editor.state.toText(props.value);
    if (!editor.state.doc.eq(doc)) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: doc }, annotations: Transaction.addToHistory.of(false) });
    }
  }, [props.value]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: config.current.reconfigure(configuration()) });
  }, [props.disabled, props.id, props.label, props.invalid, props.describedBy, props.ariaAutocomplete, props.ariaControls, props.ariaActiveDescendant, props.placeholder]);

  return <div ref={host} className={`text-editor ${props.className ?? ''}`}
    style={props.rows ? { height: `calc(${props.rows * 1.45}em + 12px)` } : undefined} />;
}
