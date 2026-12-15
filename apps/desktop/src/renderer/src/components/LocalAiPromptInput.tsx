import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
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
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const caret = useRef<number>(undefined);
  const composing = useRef(false);
  const [mention, setMention] = useState<ReturnType<typeof activeTableMention>>(null);
  const [active, setActive] = useState(0);
  const options = useMemo(() => mention && !disabled ? findAiTableMentions(tables, mention.query) : [], [tables, mention, disabled]);
  const selected = Math.min(active, options.length - 1);
  const open = !!mention && !disabled;

  useEffect(() => {
    if (caret.current === undefined) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [value]);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function updateMention(element: HTMLTextAreaElement) {
    if (composing.current || caret.current !== undefined) return;
    const next = activeTableMention(element.value, element.selectionStart, element.selectionEnd);
    if (next?.start === mention?.start && next?.end === mention?.end && next?.query === mention?.query) return;
    setMention(next);
    setActive(0);
    if (next) onSearch();
  }

  function openTableList() {
    const element = input.current;
    if (!element || disabled || composing.current) return;
    const current = activeTableMention(value, element.selectionStart, element.selectionEnd);
    if (current) {
      element.focus();
      setMention(current);
    } else {
      const at = element.selectionEnd;
      const before = value.slice(0, at);
      const after = value.slice(at);
      const prefix = before && !/[\s([{,]$/.test(before) ? ' @' : '@';
      const separator = /^[\p{L}\p{M}\p{N}_$.]/u.test(after) ? ' ' : '';
      const next = before + prefix + separator + after;
      if (next.length > AI_INPUT_LIMIT) return;
      caret.current = before.length + prefix.length;
      element.focus();
      setMention(activeTableMention(next, caret.current, caret.current));
      onChange(next);
    }
    setActive(0);
    onSearch();
  }

  useImperativeHandle(ref, () => ({ openTableList }));

  function choose(table: AiTableMention) {
    if (!mention || disabled) return false;
    const suffix = value.slice(mention.end);
    const hasSpace = /^[ \t]/.test(suffix);
    const replacement = '@' + table.token + (hasSpace ? '' : ' ');
    const next = value.slice(0, mention.start) + replacement + suffix;
    if (next.length > AI_INPUT_LIMIT) return false;
    caret.current = mention.start + replacement.length + Number(hasSpace);
    setMention(null);
    setActive(0);
    if (next === value) {
      input.current?.setSelectionRange(caret.current, caret.current);
      caret.current = undefined;
    }
    onChange(next);
    return true;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || composing.current || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (selected >= 0) choose(options[selected]);
      else event.currentTarget.form?.requestSubmit();
      return;
    }

    if (!open) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      setMention(null);
    } else if (event.key === 'Tab' && selected >= 0 && !event.shiftKey) {
      if (choose(options[selected])) event.preventDefault();
    } else if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.shiftKey) {
      event.preventDefault();
      setActive((selected + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    }
  }

  return (
    <div className="local-ai-prompt col">
      <textarea ref={input} id={id} aria-label={label} className="textarea" rows={3} maxLength={AI_INPUT_LIMIT} value={value} disabled={disabled}
        autoFocus={autoFocus}
        placeholder={text('localAiPromptInput.typeToFindATable')} aria-autocomplete="list" aria-controls={open && options.length ? id + '-tables' : undefined}
        aria-activedescendant={open && selected >= 0 ? id + '-table-' + selected : undefined}
        onChange={(event) => { onChange(event.target.value); updateMention(event.target); }}
        onSelect={(event) => updateMention(event.currentTarget)}
        onFocus={(event) => updateMention(event.currentTarget)}
        onBlur={() => setMention(null)}
        onCompositionStart={() => { composing.current = true; setMention(null); }}
        onCompositionEnd={(event) => { composing.current = false; updateMention(event.currentTarget); }}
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
