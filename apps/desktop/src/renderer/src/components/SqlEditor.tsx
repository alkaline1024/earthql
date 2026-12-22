import { RichAppMessage, UiLabel } from './LocalizedText';
import { SQL_EDITOR_DIALECTS } from '../sql-dialects';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { sql, type SQLNamespace } from '@codemirror/lang-sql';
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import type { CompletionSchema, DriverId, ExecContext, ObjectPath } from '@earthql/core';
import { completeQueryValues } from '../sql-value-completion';
import { useColumnSuggestions } from '../column-suggestions';
import { completeQueryColumns } from '../sql-column-completion';
import { sqlTableAt, tableLinks } from '../sql-table-link';
import { useApp } from '../store';
import { Kbd, Keys, shortcutLabel } from './Shortcut';
import { aiSqlEditTransaction } from '../local-ai-sql-diff';
import { multiCursor } from '../editor-multi-cursor';

const tableLinkTipKey = 'earthql.sql-table-link-tip-seen';
let tableLinkTipShown = false;

function claimTableLinkTip(): boolean {
  if (tableLinkTipShown) return false;
  tableLinkTipShown = true;
  try {
    if (localStorage.getItem(tableLinkTipKey) === 'true') return false;
    localStorage.setItem(tableLinkTipKey, 'true');
  } catch {
    // The hint still shows once during the current app session.
  }
  return true;
}

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--cm-keyword, #8a3ffc)', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: 'var(--cm-string, #198038)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--cm-number, #b45309)' },
  { tag: [t.lineComment, t.blockComment], color: 'var(--text-3)', fontStyle: 'italic' },
  { tag: [t.typeName, t.standard(t.name)], color: 'var(--cm-type, #0e7490)' },
  { tag: [t.operator, t.punctuation], color: 'var(--text-2)' },
  { tag: t.special(t.name), color: 'var(--cm-quoted, #a16207)' },
]);

function toNamespace(s: CompletionSchema | null): SQLNamespace {
  return (s?.namespaces ?? {}) as SQLNamespace;
}

export interface EditorActions {
  onBeautify(): void;
  onUglify(): void;
  onSave(): void;
  onSplit(side: 'left' | 'right' | 'up' | 'down'): void;
}

export interface SqlEditorHandle {
  getText(): string;
  /** Selected text, or '' when nothing is selected. */
  getSelection(): string;
  /** Absolute offset of the caret (the active end of the selection). */
  getCursor(): number;
  /** Absolute offset range of the selection, or null when it is empty. */
  getSelectionRange(): { from: number; to: number } | null;
  setText(text: string): void;
  /** Replaces just `[from, to)` — a single undoable step, unlike setText. */
  replaceRange(from: number, to: number, text: string): void;
  replaceAllIsolated(text: string): void;
  focus(): void;
}

export function SqlEditor({
  driver,
  initial,
  schema,
  onChange,
  handleRef,
  editorActions,
  context,
  onOpenTable,
  loadTableColumns,
}: {
  driver: DriverId;
  initial: string;
  schema: CompletionSchema | null;
  onChange?: (text: string) => void;
  handleRef: React.MutableRefObject<SqlEditorHandle | null>;
  /** Enables the Beautify / Uglify / Add to Queries / Split entries in the right-click menu. */
  editorActions?: EditorActions;
  context?: ExecContext;
  onOpenTable?: (object: ObjectPath) => void;
  loadTableColumns?: (object: ObjectPath) => Promise<string[]>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const langConf = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const linkOptions = useRef({ driver, context, onOpenTable });
  linkOptions.current = { driver, context, onOpenTable };
  const columnContext = useRef(context);
  columnContext.current = context;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [showTableLinkTip, setShowTableLinkTip] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const state = EditorState.create({
      doc: initial,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        multiCursor,
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(highlight),
        autocompletion({ activateOnTyping: true, icons: true }),
        placeholder(() => {
          const run = shortcutLabel('run', useApp.getState().keybindings);
          const hint = document.createElement('span');
          hint.textContent = `Write SQL here. ${run ? `${run} runs` : 'Run executes'} the selection, or the current statement when nothing is selected.`;
          return hint;
        }),
        langConf.current.of(sql({ dialect: SQL_EDITOR_DIALECTS[driver], upperCaseKeywords: true })),
        Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
        Prec.high(keymap.of([indentWithTab])),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap.filter((k) => k.key !== 'Mod-Enter'), ...searchKeymap, ...historyKeymap, ...completionKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
        }),
        tableLinks((state, position) => {
          const options = linkOptions.current;
          return options.onOpenTable && options.context ? sqlTableAt(state, position, options.driver, options.context) : undefined;
        }, (object) => {
          setShowTableLinkTip(false);
          linkOptions.current.onOpenTable?.(object);
        }),
        EditorView.theme({ '&': { height: '100%' } }),
      ],
    });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    handleRef.current = {
      getText: () => v.state.doc.toString(),
      getSelection: () => {
        const r = v.state.selection.main;
        return r.empty ? '' : v.state.sliceDoc(r.from, r.to);
      },
      getCursor: () => v.state.selection.main.head,
      getSelectionRange: () => {
        const r = v.state.selection.main;
        return r.empty ? null : { from: r.from, to: r.to };
      },
      setText: (text) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }),
      replaceRange: (from, to, text) => v.dispatch({ changes: { from, to, insert: text } }),
      replaceAllIsolated: (text) => v.dispatch(aiSqlEditTransaction(v.state, text)),
      focus: () => v.focus(),
    };
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autocomplete from the connection and context of this tab.
  useEffect(() => {
    view.current?.dispatch({
      effects: langConf.current.reconfigure(
        [
          sql({ dialect: SQL_EDITOR_DIALECTS[driver], upperCaseKeywords: true, schema: toNamespace(schema), defaultSchema: schema?.defaultNamespace }),
          SQL_EDITOR_DIALECTS[driver].language.data.of({
            autocomplete: (completion: CompletionContext) => {
              const values = completeQueryValues(completion, driver, useColumnSuggestions.getState().records);
              if (values) return values;
              const current = columnContext.current;
              return current ? completeQueryColumns(completion, { driver, context: current, schema, loadColumns: loadTableColumns }) : null;
            },
          }),
        ],
      ),
    });
  }, [schema, driver, loadTableColumns]);

  function openMenu(x: number, y: number) {
    setHasSelection(view.current!.state.selection.ranges.some((range) => !range.empty));
    setMenu({ x, y });
  }

  // Run an action, then hand focus back to the editor so typing continues where it was.
  function invoke(action: () => void) {
    setMenu(null);
    action();
    view.current?.focus();
  }

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  function onMenuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      setMenu(null);
      view.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === 'Home') buttons[0]?.focus();
    else if (event.key === 'End') buttons.at(-1)?.focus();
    else buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  }

  function copySelection() {
    const state = view.current!.state;
    const selections = state.selection.ranges.filter((range) => !range.empty);
    if (selections.length) void navigator.clipboard.writeText(selections.map((range) => state.sliceDoc(range.from, range.to)).join(state.lineBreak));
  }

  async function pasteAtCursor() {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return;
    }
    const v = view.current;
    if (!v || !text) return;
    const state = v.state;
    const lines = state.toText(text);
    let line = 1;
    const changes = lines.lines === state.selection.ranges.length
      ? state.changeByRange((range) => {
        const insert = lines.line(line++).text;
        return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
      })
      : state.replaceSelection(lines);
    v.dispatch(changes, { userEvent: 'input.paste', scrollIntoView: true });
    v.focus();
  }

  return (
    <>
      <div
        className="editor"
        ref={host}
        onFocus={() => {
          if (onOpenTable && claimTableLinkTip()) setShowTableLinkTip(true);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY);
        }}
      />
      {showTableLinkTip && <div className="sql-table-link-tip">
        <div className="sql-table-link-instructions" role="status">
          <RichAppMessage id="sqlEditor.openTableLink" values={{ key: <Keys keys="⌘" /> }} />
          <code>SELECT * FROM <span className="sql-table-link-example">table_name</span></code>
        </div>
        <button type="button" className="btn small" onClick={() => {
          setShowTableLinkTip(false);
          view.current?.focus();
        }}><UiLabel>Got it</UiLabel></button>
      </div>}
      {menu && (
        <div className="tab-context-menu" ref={menuRef} role="menu" aria-label="SQL Query actions" onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" disabled={!hasSelection} onClick={() => invoke(copySelection)}>
            <span><UiLabel>Copy</UiLabel></span><Kbd id="sys-copy" />
          </button>
          <button type="button" role="menuitem" onClick={() => invoke(() => void pasteAtCursor())}>
            <span><UiLabel>Paste</UiLabel></span><Kbd id="sys-paste" />
          </button>
          {editorActions && (
            <>
              <div className="conn-menu-separator" role="separator" />
              <button type="button" role="menuitem" onClick={() => invoke(editorActions.onBeautify)}>
                <span><UiLabel>Beautify</UiLabel></span><Kbd id="beautify" />
              </button>
              <button type="button" role="menuitem" onClick={() => invoke(editorActions.onUglify)}>
                <span><UiLabel>Uglify</UiLabel></span><Kbd id="uglify" />
              </button>
              <div className="conn-menu-separator" role="separator" />
              <button type="button" role="menuitem" onClick={() => invoke(editorActions.onSave)}><UiLabel>Add to Queries</UiLabel></button>
              <div className="conn-menu-separator" role="separator" />
              <button type="button" role="menuitem" onClick={() => invoke(() => editorActions.onSplit('left'))}>
                <span><UiLabel>Split Left</UiLabel></span><Kbd id="split-left" />
              </button>
              <button type="button" role="menuitem" onClick={() => invoke(() => editorActions.onSplit('right'))}>
                <span><UiLabel>Split Right</UiLabel></span><Kbd id="split-right" />
              </button>
              <button type="button" role="menuitem" onClick={() => invoke(() => editorActions.onSplit('up'))}>
                <span><UiLabel>Split Up</UiLabel></span><Kbd id="split-up" />
              </button>
              <button type="button" role="menuitem" onClick={() => invoke(() => editorActions.onSplit('down'))}>
                <span><UiLabel>Split Down</UiLabel></span><Kbd id="split-down" />
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
