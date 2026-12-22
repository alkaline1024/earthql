import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import type { EditorView } from '@codemirror/view';
import { TextEditor } from './TextEditor';
import { AI_INPUT_LIMIT } from '../../../shared/local-ai';
import { useAppMessage } from '../app-language';
import { activeTableMention, findAiTableMentions, type AiTableMention } from '../local-ai-table-mentions';

export interface LocalAiPromptHandle {
  openTableList(): void;
}

export function LocalAiPromptInput({ value, label, disabled = false, autoFocus = false, tables, incomplete, loading, onSearch, onChange, ref }: {
  value: string;
  label: string;
  disabled?: boolean;
  autoFocus?: boolean;
  tables: AiTableMention[];
  incomplete: boolean;
  loading: boolean;
  onSearch: () => void;
  onChange: (text: string) => void;
  ref?: Ref<LocalAiPromptHandle>;
}) {
  const text = useAppMessage();
  const id = useId();
  const input = useRef<EditorView>(null);
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [mention, setMention] = useState<ReturnType<typeof activeTableMention>>(null);
  const [active, setActive] = useState(0);
  const options = useMemo(() => mention && !disabled ? findAiTableMentions(tables, mention.query) : [], [tables, mention, disabled]);
  const selected = Math.min(active, options.length - 1);
  const open = !!mention && !disabled;

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function updateMention(view: EditorView) {
    if (composing.current) return;
    const { selection, doc } = view.state;
    const next = selection.ranges.length === 1
      ? activeTableMention(doc.toString(), selection.main.from, selection.main.to)
      : null;
    if (next?.start === mention?.start && next?.end === mention?.end && next?.query === mention?.query) return;
    setMention(next);
    setActive(0);
    if (next) onSearch();
  }

  function openTableList() {
    const view = input.current;
    if (!view || disabled || composing.current) return;
    const { selection, doc } = view.state;
    const currentValue = doc.toString();
    const current = activeTableMention(currentValue, selection.main.from, selection.main.to);
    if (current) {
      if (selection.ranges.length > 1) view.dispatch({ selection: selection.main });
      view.focus();
      setMention(current);
    } else {
      const at = selection.main.to;
      const before = currentValue.slice(0, at);
      const after = currentValue.slice(at);
      const prefix = before && !/[\s([{,]$/.test(before) ? ' @' : '@';
      const separator = /^[\p{L}\p{M}\p{N}_$.]/u.test(after) ? ' ' : '';
      const next = before + prefix + separator + after;
      if (next.length > AI_INPUT_LIMIT) return;
      const caret = before.length + prefix.length;
      view.focus();
      view.dispatch({ changes: { from: at, insert: prefix + separator }, selection: { anchor: caret }, userEvent: 'input' });
      setMention(activeTableMention(next, caret, caret));
    }
    setActive(0);
    onSearch();
  }

  useImperativeHandle(ref, () => ({ openTableList }));

  function choose(table: AiTableMention) {
    const view = input.current;
    if (!view || !mention || disabled) return false;
    const currentValue = view.state.doc.toString();
    const suffix = currentValue.slice(mention.end);
    const hasSpace = /^[ \t]/.test(suffix);
    const replacement = '@' + table.token + (hasSpace ? '' : ' ');
    const next = currentValue.slice(0, mention.start) + replacement + suffix;
    if (next.length > AI_INPUT_LIMIT) return false;
    const caret = mention.start + replacement.length + Number(hasSpace);
    view.dispatch({ changes: { from: mention.start, to: mention.end, insert: replacement }, selection: { anchor: caret }, userEvent: 'input' });
    setMention(null);
    setActive(0);
    return true;
  }

  function handleKeyDown(event: KeyboardEvent, view: EditorView): boolean {
    if (event.isComposing || composing.current || event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat) return true;
      if (selected >= 0) choose(options[selected]);
      else view.contentDOM.closest('form')?.requestSubmit();
      return true;
    }

    if (!open || view.state.selection.ranges.length > 1) return false;
    if (event.key === 'Escape') {
      event.stopPropagation();
      setMention(null);
      return true;
    }
    if (event.key === 'Tab' && selected >= 0 && !event.shiftKey) return choose(options[selected]);
    if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.shiftKey) {
      setActive((selected + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
      return true;
    }
    return false;
  }

  return (
    <div className="local-ai-prompt col">
      <TextEditor editorRef={input} id={id} label={label} className="textarea" rows={3} maxLength={AI_INPUT_LIMIT} value={value} disabled={disabled}
        autoFocus={autoFocus} initialSelection="end"
        placeholder={text('localAiPromptInput.typeToFindATable')} ariaAutocomplete="list" ariaControls={open && options.length ? id + '-tables' : undefined}
        ariaActiveDescendant={open && selected >= 0 ? id + '-table-' + selected : undefined}
        onChange={onChange}
        onUpdate={(update) => { if (update.view.hasFocus && (update.docChanged || update.selectionSet)) updateMention(update.view); }}
        onFocus={updateMention}
        onBlur={() => setMention(null)}
        onCompositionStart={() => { composing.current = true; setMention(null); }}
        onCompositionEnd={(view) => { composing.current = false; updateMention(view); }}
        onKeyDown={handleKeyDown} />
      {open && (
        <div className="toolbar-menu local-ai-table-menu" onMouseDown={(event) => event.preventDefault()}>
          {options.length ? (
            <div id={id + '-tables'} ref={list} role="listbox" aria-label="Matching tables">
              {options.map((table, index) => (
                <div key={table.token} role="option" id={id + '-table-' + index} aria-selected={selected === index}
                  onPointerMove={() => setActive(index)} onClick={() => choose(table)}>
                  <strong>{table.table}</strong><span className="muted small">{table.namespace}</span>
                </div>
              ))}
            </div>
          ) : <div className="muted small local-ai-table-empty" role="status">
            {loading ? 'Finding tables…' : tables.length ? 'No matching tables.' : 'Table suggestions are unavailable.'}
            {incomplete && !loading && text('localAiPromptInput.onlyLoadedTablesAreIncluded')}
          </div>}
        </div>
      )}
    </div>
  );
}
