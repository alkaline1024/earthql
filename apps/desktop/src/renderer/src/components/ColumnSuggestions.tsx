import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { describePath, type ObjectPath } from '@earthql/core';
import { DEFAULT_DISTINCT_SUGGESTIONS, suggestionColumnKey, suggestionsFor } from '../../../shared/column-suggestions';
import { api, errorInfo } from '../api';
import { saveColumnSuggestions, useColumnSuggestions } from '../column-suggestions';
import { Modal, Spinner } from './common';
import { UiLabel } from './LocalizedText';
import { TextEditor } from './TextEditor';
import { MaterialIcon } from './MaterialIcon';

interface TableSource { profileId: string; object: ObjectPath }

export function SuggestionFilterInput({ column, multiple, value, onChange, onKeyDown, onBlur, ...props }: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  column: string; multiple?: boolean; value: string; onChange: (value: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState(-1);
  const records = useColumnSuggestions((state) => state.records);
  const values = suggestionsFor(records, column);
  const comma = multiple ? value.lastIndexOf(',') : -1;
  const prefix = comma >= 0 ? value.slice(0, comma + 1) + ' ' : '';
  const query = (comma >= 0 ? value.slice(comma + 1).trimStart() : value).toLowerCase();
  const options = values.filter((item) => (!multiple || (item.trim() && !item.includes(','))) && (showAll || item.toLowerCase().includes(query)));
  const visible = open && options.length > 0 && !props.disabled;
  const selected = Math.min(Math.max(active, 0), options.length - 1);

  useEffect(() => {
    if (visible && active >= 0) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [visible, selected, active]);

  function close() { setOpen(false); setShowAll(false); setActive(-1); }
  function choose(item: string) { onChange(prefix + item); close(); }

  return <div className={`filter-suggestion-field${values.length ? ' has-suggestions' : ''}`}>
    <input {...props} ref={input} value={value} role={values.length ? 'combobox' : undefined}
      aria-autocomplete={values.length ? 'list' : undefined} aria-expanded={values.length ? visible : undefined}
      aria-controls={visible ? id : undefined} aria-activedescendant={visible ? `${id}-${selected}` : undefined}
      onClick={() => { setOpen(true); setShowAll(false); setActive(-1); }}
      onChange={(event) => { onChange(event.target.value); setOpen(true); setShowAll(false); setActive(-1); }}
      onBlur={(event) => { close(); onBlur?.(event); }}
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          if (visible && event.key === 'Tab') {
            if (prefix + options[selected] !== value) { event.preventDefault(); choose(options[selected]); return; }
            close();
          }
          if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            setOpen(true);
            setActive(active < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) :
              (selected + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
            return;
          }
          if (visible && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
          if (visible && event.key === 'Enter') {
            if (active >= 0) { event.preventDefault(); choose(options[selected]); return; }
            close();
          }
        }
        onKeyDown?.(event);
      }} />
    {!!values.length && <button className="filter-suggestion-toggle" type="button" tabIndex={-1} disabled={props.disabled}
      aria-label="Show column suggestions" aria-expanded={visible} onMouseDown={(event) => event.preventDefault()}
      onClick={() => { input.current?.focus(); if (visible) close(); else { setShowAll(true); setOpen(true); setActive(-1); } }}><MaterialIcon name="chevron" size={14} /></button>}
    {visible && <div className="filter-suggestion-list" id={id} role="listbox" ref={list} aria-label="Column suggestions">
      {options.map((option, index) => <div key={option} id={`${id}-${index}`} role="option" aria-selected={index === selected}
        title={option} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>{option || "'' (empty string)"}</div>)}
    </div>}
  </div>;
}

export function ColumnSuggestionSettings() {
  const records = useColumnSuggestions((state) => state.records);
  const [column, setColumn] = useState<string>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const current = records.find((record) => suggestionColumnKey(record.column) === suggestionColumnKey(column ?? ''));

  function createColumn(event: React.FormEvent) {
    event.preventDefault();
    try {
      saveColumnSuggestions(undefined, { column: name.trim(), values: [] });
      setColumn(name.trim());
      setName('');
      setError('');
    } catch (error) { setError(errorInfo(error).message); }
  }

  return <div className="col column-suggestions" style={{ gap: 12 }}>
    <p className="muted"><UiLabel>Suggestions are shared by column name across your connections and stored locally on this device.</UiLabel></p>
    <form className="row" onSubmit={createColumn}>
      <input className="input mono" style={{ flex: 1 }} placeholder="Column name, e.g. company_code" aria-label="Column name" value={name} onChange={(event) => setName(event.target.value)} />
      <button className="btn primary" type="submit" disabled={!name.trim()}><UiLabel>Add column</UiLabel></button>
    </form>
    {error && <p role="alert" className="danger-text">{error}</p>}
    <select className="select" aria-label="Saved suggestion columns" value={current?.column ?? ''} onChange={(event) => setColumn(event.target.value)}>
      <option value=""><UiLabel>Select a column</UiLabel></option>
      {[...records].sort((a, b) => a.column.localeCompare(b.column)).map((record) => <option key={record.column} value={record.column}>{record.column} ({record.values.length.toLocaleString()})</option>)}
    </select>
    {current && <ColumnSuggestionEditor key={current.column} column={current.column} onRename={setColumn} onDelete={() => setColumn(undefined)} />}
  </div>;
}

export function ColumnSuggestionDialog({ column, source, pickLabel, onFilter, onClose }: {
  column: string; source: TableSource; pickLabel: string; onFilter: (value: string) => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return <Modal title={`Column suggestions · ${column}`} onClose={() => { if (!busy) onClose(); }}>
    <ColumnSuggestionEditor column={column} source={source} pickLabel={pickLabel} onFilter={(value) => { onFilter(value); onClose(); }} setBusy={setBusy} />
  </Modal>;
}

function ColumnSuggestionEditor({ column, source, pickLabel, onFilter, onRename, onDelete, setBusy }: {
  column: string; source?: TableSource; pickLabel?: string; onFilter?: (value: string) => void;
  onRename?: (column: string) => void; onDelete?: () => void; setBusy?: (busy: boolean) => void;
}) {
  const records = useColumnSuggestions((state) => state.records);
  const current = records.find((record) => suggestionColumnKey(record.column) === suggestionColumnKey(column));
  const values = current?.values ?? [];
  const [columnName, setColumnName] = useState(column);
  const [deleteColumn, setDeleteColumn] = useState(false);
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [bulk, setBulk] = useState<string>();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setLoading] = useState(false);
  const [count, setCount] = useState<string>();
  const [loadQuantity, setLoadQuantity] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const matches = values.filter((item) => item.toLowerCase().includes(search.toLowerCase()));
  const pageSize = 50;
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const loadLimit = Number(loadQuantity);
  const validLoad = count !== undefined && Number.isSafeInteger(loadLimit) && loadLimit > 0 && BigInt(loadLimit) <= BigInt(count);

  function update(mutation: (values: string[]) => string[]) {
    const latest = useColumnSuggestions.getState().records.find((record) => suggestionColumnKey(record.column) === suggestionColumnKey(column));
    saveColumnSuggestions(latest?.column, { column: latest?.column ?? column, values: [...new Set(mutation(latest?.values ?? []))] });
  }

  function action(fn: () => void) {
    setError('');
    setStatus('');
    try { fn(); } catch (error) { setError(errorInfo(error).message); }
  }

  async function run(fn: () => Promise<void>) {
    setLoading(true);
    setBusy?.(true);
    setError('');
    setStatus('');
    try { await fn(); } catch (error) { setError(errorInfo(error).message); }
    finally { setLoading(false); setBusy?.(false); }
  }

  return <div className="col column-suggestions" style={{ gap: 10 }}>
    {onRename && <form className="row" onSubmit={(event) => {
      event.preventDefault();
      action(() => { saveColumnSuggestions(current?.column, { column: columnName.trim(), values }); onRename(columnName.trim()); });
    }}>
      <input className="input mono" style={{ flex: 1 }} aria-label="Rename column" value={columnName} onChange={(event) => setColumnName(event.target.value)} />
      <button type="submit" className="btn" disabled={!columnName.trim() || columnName.trim() === column}><UiLabel>Rename</UiLabel></button>
      <button type="button" className="btn danger" onClick={() => setDeleteColumn(true)}><UiLabel>Delete column</UiLabel></button>
    </form>}
    {deleteColumn && <div className="column-suggestions-confirm">
      <p>Delete all {values.length.toLocaleString()} saved suggestions for <code>{column}</code>?</p>
      <div className="row"><button className="btn" onClick={() => setDeleteColumn(false)}><UiLabel>Cancel</UiLabel></button>
        <button className="btn danger" onClick={() => action(() => { saveColumnSuggestions(current?.column); onDelete?.(); })}><UiLabel>Delete</UiLabel></button></div>
    </div>}
    {source && <>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn" disabled={busy || count !== undefined} onClick={() => void run(async () => {
          const found = await api.data.distinctColumnCount(source.profileId, source.object, column);
          setCount(found);
          setLoadQuantity(String(BigInt(found) > BigInt(DEFAULT_DISTINCT_SUGGESTIONS) ? DEFAULT_DISTINCT_SUGGESTIONS : found));
        })}><UiLabel>Load distinct values…</UiLabel></button>
        <span className="muted small mono">{describePath(source.object)}</span>
        {busy && <Spinner />}
      </div>
      {count !== undefined && <div className="column-suggestions-confirm" role="alert">
        <strong>{BigInt(count).toLocaleString()} distinct non-NULL values found</strong>
        {count !== '0' ? <>
          <label className="row"><UiLabel>Values to load</UiLabel><input className="input" type="number" min={1} max={count} step={1} value={loadQuantity} disabled={busy} onChange={(event) => setLoadQuantity(event.target.value)} /></label>
          <p className="muted small">Load distinct values in ascending order into your local suggestions. Already saved values will be kept.</p>
        </> : <p className="muted small">There are no values to load.</p>}
        <div className="row">
          <button className="btn" disabled={busy} onClick={() => setCount(undefined)}><UiLabel>Cancel</UiLabel></button>
          <button className="btn primary" disabled={busy || !validLoad} onClick={() => void run(async () => {
            const loaded = await api.data.distinctColumnValues(source.profileId, source.object, column, loadLimit);
            let added = 0;
            update((existing) => { const next = [...new Set([...existing, ...loaded])]; added = next.length - existing.length; return next; });
            setCount(undefined);
            setStatus(`${loaded.length.toLocaleString()} values loaded, ${added.toLocaleString()} new suggestions saved.`);
          })}><UiLabel>Load and save</UiLabel></button>
        </div>
      </div>}
    </>}
    <form className="row" style={{ alignItems: 'flex-start' }} onSubmit={(event) => {
      event.preventDefault();
      action(() => {
        update((existing) => editing === null ? [...existing, value] : existing.map((item) => item === editing ? value : item));
        setEditing(null); setValue('');
      });
    }}>
      <TextEditor rows={1} className="textarea mono column-suggestion-input" placeholder="Enter a value" label="Suggestion value" disabled={busy} value={value} onChange={setValue} />
      <button className="btn primary" type="submit" disabled={busy || (editing === null ? value === '' || values.includes(value) : editing === value)}><UiLabel>{editing === null ? 'Add value' : 'Save value'}</UiLabel></button>
      {editing !== null && <button className="btn" type="button" onClick={() => { setEditing(null); setValue(''); }}><UiLabel>Cancel</UiLabel></button>}
      {editing === null && <button className="btn" type="button" disabled={busy || bulk !== undefined} onClick={() => setBulk('')}><UiLabel>Paste values…</UiLabel></button>}
    </form>
    {bulk !== undefined && <form className="column-suggestions-confirm" onSubmit={(event) => {
      event.preventDefault();
      action(() => { update((existing) => [...existing, ...bulk.split(/\r?\n/).filter((item) => item !== '')]); setBulk(undefined); });
    }}>
      <textarea className="input mono" rows={4} placeholder="One value per line" aria-label="Paste suggestion values" value={bulk} onChange={(event) => setBulk(event.target.value)} />
      <div className="row"><button type="button" className="btn" onClick={() => setBulk(undefined)}><UiLabel>Cancel</UiLabel></button>
        <button type="submit" className="btn primary" disabled={busy || !bulk.trim()}><UiLabel>Add values</UiLabel></button></div>
    </form>}
    <div className="row">
      <input className="input" style={{ flex: 1 }} placeholder="Search values" aria-label="Search values" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
      <span className="muted small">{matches.length.toLocaleString()} / {values.length.toLocaleString()}</span>
    </div>
    <div className="column-suggestions-list">
      {!matches.length && <p className="muted small" style={{ padding: 8 }}>No saved values match.</p>}
      {matches.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize).map((item) => <div className="column-suggestions-row" key={item}>
        <span className="mono" title={item}>{item === '' ? "'' (empty string)" : item}</span>
        {onFilter && <button className="btn small" disabled={busy} onClick={() => onFilter(item)}><UiLabel>{pickLabel ?? 'Filter'}</UiLabel></button>}
        <button className="btn small" disabled={busy} onClick={() => { setEditing(item); setValue(item); }}><UiLabel>Edit</UiLabel></button>
        <button className="btn small danger" disabled={busy} onClick={() => action(() => { update((existing) => existing.filter((entry) => entry !== item)); if (editing === item) { setEditing(null); setValue(''); } })}><UiLabel>Delete</UiLabel></button>
      </div>)}
    </div>
    {matches.length > pageSize && <div className="row">
      <button className="btn small" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}><UiLabel>Previous</UiLabel></button>
      <span className="muted small">{pageIndex + 1} / {Math.ceil(matches.length / pageSize)}</span>
      <button className="btn small" disabled={(pageIndex + 1) * pageSize >= matches.length} onClick={() => setPage(pageIndex + 1)}><UiLabel>Next</UiLabel></button>
    </div>}
    {error && <p role="alert" className="danger-text">{error}</p>}
    {status && <p role="status" className="muted">{status}</p>}
  </div>;
}
