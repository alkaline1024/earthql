import { UiLabel, AppMessage } from './LocalizedText';
import { backgroundTransfer, trackTransfer } from '../background-transfer';
import { useEffect, useRef, useState } from 'react';
import { describePath, type ObjectPath, type TreeNode } from '@earthql/core';
import type { ExportResult, TableExportItem, TableExportOptions, TableFileFormat } from '../../../shared/api';
import { api, errorInfo, uid } from '../api';
import { connectionName, profileOf, useApp } from '../store';
import { FILE_NAME_TOKENS, tableFileName } from '../table-file-name';
import { ErrorView, Modal, Spinner } from './common';
import { ExportProgressModal, ExportSuccessModal, exportSummary } from './ExportProgress';

export function TableExportDialog({ profileId, object, selectedObjects, views = [], onClose }: { profileId: string; object: ObjectPath; selectedObjects?: ObjectPath[]; views?: ObjectPath[]; onClose: () => void }) {
  const [discoveredViews, setDiscoveredViews] = useState<ObjectPath[]>(views);
  const isView = (target: ObjectPath) => discoveredViews.some((view) => describePath(view) === describePath(target));
  const defaultItem = (target: ObjectPath, checked: boolean): TableExportItem => ({
    object: target,
    data: checked,
    structure: checked && !isView(target),
    drop: checked && !isView(target),
  });
  const [items, setItems] = useState<TableExportItem[]>(() => (selectedObjects ?? [object]).map((target) => defaultItem(target, true)));
  const [schema, setSchema] = useState(object.schema);
  const [schemas, setSchemas] = useState<string[]>(object.schema ? [object.schema] : []);
  const [tables, setTables] = useState<ObjectPath[]>(selectedObjects ?? [object]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [options, setOptions] = useState<TableExportOptions>({ format: 'csv', suggestedName: '', delimiter: ',', quote: 'needed', quoteCharacter: '"', separateFiles: true, lineBreak: '\n', decimal: '.', headers: true, nullToEmpty: false, replaceLineBreaks: false, bom: true, gzip: false });
  const [pattern, setPattern] = useState('{database}_{table}_{year}-{month}-{day}');
  const [customize, setCustomize] = useState(false);
  const [customDelimiter, setCustomDelimiter] = useState(false);
  const [customQuote, setCustomQuote] = useState(false);
  const [fieldPicker, setFieldPicker] = useState<{ object: ObjectPath; columns: string[]; selected: string[] } | null>(null);
  const [fieldError, setFieldError] = useState('');
  const [loadingFields, setLoadingFields] = useState(false);
  const [draftPattern, setDraftPattern] = useState(pattern);
  const profile = profileOf(profileId)?.profile;
  const context = { connection: connectionName(profileId), object, tag: profile?.env.name ?? '' };
  const [fileName, setFileName] = useState(() => tableFileName(pattern, context));
  const [exportId] = useState(uid);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState(0);
  const [total, setTotal] = useState<number | undefined>();
  const [phase, setPhase] = useState<'configure' | 'progress' | 'success'>('configure');
  const [stopping, setStopping] = useState(false);
  const [donePath, setDonePath] = useState<string | undefined>();
  const [result, setResult] = useState<ExportResult | null>(null);
  const inFlight = useRef<Promise<ExportResult> | null>(null);
  const backgrounded = useRef(false);
  const allCheckbox = useRef<HTMLInputElement>(null);
  const toast = useApp((state) => state.toast);
  const exportInBackground = useApp((state) => state.exportInBackground);
  const exportSuccessDialog = useApp((state) => state.exportSuccessDialog);
  const isSql = options.format === 'sql';
  const enabledItems = items.filter((item) => isSql ? item.data || item.structure : item.data);
  const visibleSelected = tables.filter((table) => enabledItems.some((item) => describePath(item.object) === describePath(table))).length;
  const extension = !isSql && options.separateFiles ? '' : !isSql && options.format !== 'xlsx' && enabledItems.length > 1 ? 'zip' : options.format + (isSql && options.gzip ? '.gz' : '');

  useEffect(() => {
    let current = true;
    setLoading(true); setListError('');
    const parent: TreeNode | null = schema ? { kind: 'schema', name: schema, path: { catalog: object.catalog, database: object.database }, hasChildren: true }
      : object.database ? { kind: 'database', name: object.database, path: { catalog: object.catalog }, hasChildren: true }
      : object.catalog ? { kind: 'catalog', name: object.catalog, path: {}, hasChildren: true } : null;
    void api.meta.children(profileId, parent).then((nodes) => {
      if (!current) return;
      const objects = nodes.filter((node) => node.kind === 'table' || node.kind === 'view').map((node) => node.path as ObjectPath);
      for (const target of selectedObjects ?? [object]) if (target.schema === schema && !objects.some((candidate) => describePath(candidate) === describePath(target))) objects.push(target);
      setTables(objects);
      setDiscoveredViews((currentViews) => [...currentViews, ...nodes.filter((node) => node.kind === 'view').map((node) => node.path as ObjectPath)]);
    }).catch((error) => { if (current) setListError(errorInfo(error).message); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [profileId, object, selectedObjects, schema]);
  useEffect(() => {
    if (!object.schema) return;
    let current = true;
    const parent: TreeNode | null = object.catalog ? { kind: 'catalog', name: object.catalog, path: {}, hasChildren: true }
      : object.database ? { kind: 'database', name: object.database, path: {}, hasChildren: true } : null;
    if (!parent) return;
    void api.meta.children(profileId, parent).then((nodes) => {
      if (current) setSchemas([...new Set([object.schema!, ...nodes.filter((node) => node.kind === 'schema').map((node) => node.name)])]);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [profileId, object]);
  useEffect(() => api.exports.onProgress((progress) => { if (progress.exportId === exportId) { setRows(progress.rows); setTotal(progress.total); } }), [exportId]);
  useEffect(() => { if (allCheckbox.current) allCheckbox.current.indeterminate = visibleSelected > 0 && visibleSelected < tables.length; }, [visibleSelected, tables.length]);

  const updateOption = <K extends keyof TableExportOptions>(key: K, value: TableExportOptions[K]) => setOptions((previous) => ({ ...previous, [key]: value }));
  function toggle(target: ObjectPath, field: 'data' | 'structure' | 'drop', checked: boolean) {
    setItems((current) => {
      const existing = current.find((item) => describePath(item.object) === describePath(target)) ?? { object: target, data: false, structure: false, drop: false };
      const updated = !isSql && field === 'data' ? { ...defaultItem(target, checked), columns: existing.columns } : { ...existing, [field]: checked };
      if (field === 'drop' && checked) updated.structure = true;
      if (field === 'structure' && !checked) updated.drop = false;
      return [...current.filter((item) => describePath(item.object) !== describePath(target)), updated];
    });
  }
  async function chooseFields(item: TableExportItem) {
    setLoadingFields(true); setFieldError('');
    try {
      const structure = await api.meta.structure(profileId, item.object);
      if (structure.columnsStatus.state !== 'ok') throw Error('Column metadata is unavailable.');
      const columns = structure.columns.map((column) => column.name);
      setFieldPicker({ object: item.object, columns, selected: item.columns ?? columns });
    } catch (cause) { setFieldError(errorInfo(cause).message); }
    finally { setLoadingFields(false); }
  }
  async function run() {
    if (running || !enabledItems.length) return;
    setRunning(true);
    const selected = enabledItems;
    const start = () => api.tableFiles.export(exportId, profileId, selected, { ...options, suggestedName: fileName });
    const cancel = () => api.tableFiles.cancel(exportId);
    if (exportInBackground) {
      void backgroundTransfer(exportId, 'Export', fileName, start, cancel);
      onClose();
      return;
    }
    setResult(null); setRows(0); setTotal(undefined); setStopping(false);
    setPhase('progress');
    const promise = start();
    inFlight.current = promise;
    let outcome: ExportResult;
    try { outcome = await promise; }
    catch (error) { outcome = { status: 'error', error: errorInfo(error) }; }
    inFlight.current = null;
    if (backgrounded.current) return;
    setRunning(false);
    setStopping(false);
    if (outcome.status === 'ok') {
      if (exportSuccessDialog) { setDonePath(outcome.path); setPhase('success'); }
      else { toast('ok', { id: 'notification.exportComplete', values: { count: outcome.rows?.toLocaleString() ?? 0 } }, 'Export'); onClose(); }
    } else {
      if (outcome.status !== 'dialog-cancelled') setResult(outcome);
      setPhase('configure');
    }
  }
  function toBackground() {
    if (!inFlight.current) return;
    backgrounded.current = true;
    void trackTransfer(exportId, 'Export', fileName, inFlight.current, () => api.tableFiles.cancel(exportId));
    onClose();
  }

  const summary = exportSummary(enabledItems.map((item) => item.object.name));
  if (phase === 'progress') return <ExportProgressModal title={enabledItems.length > 1 ? 'Export multiple tables' : 'Export table'} summary={summary} rows={rows} total={total} stopping={stopping} onStop={() => { setStopping(true); void api.tableFiles.cancel(exportId).catch(() => setStopping(false)); }} onBackground={toBackground} />;
  if (phase === 'success') return <ExportSuccessModal path={donePath} onClose={onClose} />;

  return <>
    <Modal title="Export tables" onClose={() => { if (!running && !customize && !fieldPicker && !loadingFields) onClose(); }} footer={<>
      {running && <><Spinner /><span className="muted"><UiLabel>Starting export…</UiLabel></span></>}
      <span className="spacer" />
      <button className="btn" disabled={running} onClick={onClose}><UiLabel>Cancel</UiLabel></button><button className="btn primary" disabled={running || !enabledItems.length || !fileName.trim()} onClick={() => void run()}><UiLabel>Export…</UiLabel></button>
    </>}>
      <fieldset className="table-transfer-fieldset" disabled={running}>
        <div className="table-export-layout">
          <section className="table-export-items" aria-label="Tables to export">
            <div className="table-export-list-head"><b><UiLabel>Items</UiLabel></b><label className="check"><input ref={allCheckbox} type="checkbox" aria-label="Select all tables" checked={visibleSelected === tables.length && tables.length > 0} onChange={(event) => setItems((current) => [...current.filter((item) => !tables.some((table) => describePath(item.object) === describePath(table))), ...tables.map((table) => defaultItem(table, event.target.checked))])} /><UiLabel>All</UiLabel></label></div>
            <div className={`table-export-column-head${isSql ? ' with-sql' : ''}`}><span>{schemas.length > 1 ? <select className="select" aria-label="Schema" value={schema} onChange={(event) => setSchema(event.target.value)}>{schemas.map((name) => <option key={name} value={name}>{name}</option>)}</select> : schema ?? object.database ?? object.catalog ?? 'Tables'}</span>{isSql && <><span title="Create table structure"><UiLabel>Structure</UiLabel></span><span title="DROP TABLE before CREATE"><UiLabel>Drop</UiLabel></span></>}<span><UiLabel>Data</UiLabel></span></div>
            <div className="table-export-table-list">
              {loading && <span className="muted"><Spinner /> Loading tables…</span>}
              {tables.map((table) => {
                const item = items.find((item) => describePath(item.object) === describePath(table));
                return <div key={describePath(table)} className={`table-export-object${isSql ? ' with-sql' : ''}`}><span title={describePath(table)}>▦ {table.name}</span>
                  {isSql && <><input aria-label={`${table.name}: Structure`} type="checkbox" disabled={isView(table)} checked={!!item?.structure} onChange={(event) => toggle(table, 'structure', event.target.checked)} /><input aria-label={`${table.name}: Drop`} type="checkbox" disabled={isView(table)} checked={!!item?.drop} onChange={(event) => toggle(table, 'drop', event.target.checked)} /></>}
                  <input aria-label={`${table.name}: Data`} type="checkbox" checked={!!item?.data} onChange={(event) => toggle(table, 'data', event.target.checked)} /></div>;
              })}
            </div>
            {listError && <div className="muted small">Could not list other tables: {listError}</div>}
          </section>
          <section className="table-export-settings">
            <div className="segmented table-export-formats" role="group" aria-label="Export format">{(['csv', 'json', 'sql', 'xlsx'] as TableFileFormat[]).map((format) => <button key={format} className={options.format === format ? 'on' : ''} onClick={() => updateOption('format', format)}>{format === 'xlsx' ? 'EXCEL' : format.toUpperCase()}</button>)}</div>
            <div className="table-export-format-options">
              {options.format === 'csv' && <>
                <label className="check"><input type="checkbox" checked={options.nullToEmpty} onChange={(event) => updateOption('nullToEmpty', event.target.checked)} /><UiLabel>Convert NULL to empty</UiLabel></label>
                <label className="check"><input type="checkbox" checked={options.replaceLineBreaks} onChange={(event) => updateOption('replaceLineBreaks', event.target.checked)} /><UiLabel>Convert line breaks to spaces</UiLabel></label>
                <label className="check"><input type="checkbox" checked={options.headers} onChange={(event) => updateOption('headers', event.target.checked)} /><UiLabel>Put field names in the first row</UiLabel></label>
                <div className="table-export-option-grid">
                  <label htmlFor="export-delimiter"><UiLabel>Delimiter</UiLabel></label><div className="col"><select id="export-delimiter" className="select" value={customDelimiter ? 'custom' : options.delimiter} onChange={(event) => { setCustomDelimiter(event.target.value === 'custom'); updateOption('delimiter', event.target.value === 'custom' ? '|' : event.target.value); }}><option value=","><UiLabel>Comma (,)</UiLabel></option><option value=";"><UiLabel>Semicolon (;)</UiLabel></option><option value={'\t'}><UiLabel>Tab</UiLabel></option><option value="|"><UiLabel>Pipe (|)</UiLabel></option><option value="custom"><UiLabel>Custom</UiLabel></option></select>{customDelimiter && <input className="input" aria-label="Custom delimiter" value={options.delimiter} onChange={(event) => updateOption('delimiter', event.target.value)} />}</div>
                  <label htmlFor="export-quote"><UiLabel>Quote</UiLabel></label><select id="export-quote" className="select" value={options.quote} onChange={(event) => updateOption('quote', event.target.value as 'needed' | 'all')}><option value="needed"><UiLabel>If needed</UiLabel></option><option value="all"><UiLabel>All fields</UiLabel></option></select>
                  <label htmlFor="export-quote-character"><UiLabel>Quote character</UiLabel></label><div className="col"><select id="export-quote-character" className="select" value={customQuote ? 'custom' : options.quoteCharacter} onChange={(event) => { setCustomQuote(event.target.value === 'custom'); updateOption('quoteCharacter', event.target.value === 'custom' ? '~' : event.target.value); }}><option value={'"'}>"</option><option value="'">'</option><option value="custom"><UiLabel>Custom</UiLabel></option></select>{customQuote && <input className="input" aria-label="Custom quote" value={options.quoteCharacter} onChange={(event) => updateOption('quoteCharacter', event.target.value)} />}</div>
                  <label htmlFor="export-linebreak"><UiLabel>Line break</UiLabel></label><select id="export-linebreak" className="select" value={options.lineBreak} onChange={(event) => updateOption('lineBreak', event.target.value as '\n' | '\r\n' | '\r')}><option value={'\n'}>LF (\n)</option><option value={'\r\n'}>CRLF (\r\n)</option><option value={'\r'}>CR (\r)</option></select>
                  <label htmlFor="export-decimal"><UiLabel>Decimal</UiLabel></label><select id="export-decimal" className="select" value={options.decimal} onChange={(event) => updateOption('decimal', event.target.value as '.' | ',')}><option value=".">.</option><option value=",">,</option></select>
                </div>
                <label className="check"><input type="checkbox" checked={options.bom} onChange={(event) => updateOption('bom', event.target.checked)} /><UiLabel>UTF-8 BOM (for Excel)</UiLabel></label>
                <span className="muted small"><AppMessage id="tableExportDialog.emptyStringsAreQuotedToDistinguishThemFrom" /></span>
                <span className="muted small"><AppMessage id="tableExportDialog.tablePlusCsvCompatibility" /></span>
              </>}
              {options.format === 'json' && <><p className="muted"><AppMessage id="tableExportDialog.exportDataAsAJsonArrayOfObjects" /></p><p className="muted small"><AppMessage id="tableExportDialog.tablePlusJsonCompatibility" /></p></>}
              {isSql && <><label className="check"><input type="checkbox" checked={options.gzip} onChange={(event) => updateOption('gzip', event.target.checked)} /><UiLabel>Compress the file using Gzip</UiLabel></label><p className="muted small"><AppMessage id="tableExportDialog.chooseStructureDropAndDataPerTableSql" /></p></>}
              {options.format === 'xlsx' && <><p className="muted"><UiLabel>{options.separateFiles ? "Export one Excel workbook per table." : "Export one worksheet per table in an Excel workbook."}</UiLabel></p><label className="check"><input type="checkbox" checked={options.headers} onChange={(event) => updateOption('headers', event.target.checked)} /><UiLabel>Include column headers</UiLabel></label><span className="muted small"><AppMessage id="tableExportDialog.textStaysTextIncludingLongNumericStringsAnd" /></span></>}
            </div>
            {!isSql && <label className="check"><input type="checkbox" checked={options.separateFiles} onChange={(event) => updateOption('separateFiles', event.target.checked)} /><UiLabel>One file per table in a folder</UiLabel></label>}
            {enabledItems.length === 1 && enabledItems[0].data && <div className="row"><button className="btn" disabled={loadingFields} onClick={() => void chooseFields(enabledItems[0])}>{loadingFields && <Spinner />}<UiLabel>Choose columns…</UiLabel></button><span className="muted small">{enabledItems[0].columns ? enabledItems[0].columns.length + ' columns' : <UiLabel>All columns</UiLabel>}</span></div>}
            {fieldError && <span className="err">{fieldError}</span>}
            <div className="table-export-filename"><label htmlFor="table-export-filename"><UiLabel>{extension ? "File name" : "Folder name"}</UiLabel></label><input id="table-export-filename" className="input" value={fileName} onChange={(event) => setFileName(event.target.value)} /><span className="muted">{extension ? "." + extension : ""}</span><button className="btn" onClick={() => { setDraftPattern(pattern); setCustomize(true); }}><UiLabel>Customize…</UiLabel></button></div>
            <div className="muted small"><UiLabel>{`${enabledItems.length} ${enabledItems.length === 1 ? 'table' : 'tables'} selected`}</UiLabel>{extension === 'zip' && <> · <UiLabel>One file per table, bundled in ZIP</UiLabel></>}</div>
          </section>
        </div>
      </fieldset>
      {result?.status === 'error' && result.error && <ErrorView error={result.error} />}
      {result?.status === 'cancelled-by-user' && <p className="muted"><UiLabel>Export stopped. No partial file was saved.</UiLabel></p>}
    </Modal>
    {fieldPicker && <Modal narrow title="Choose export columns" onClose={() => setFieldPicker(null)} footer={<><span className="spacer" /><button className="btn" onClick={() => setFieldPicker(null)}><UiLabel>Cancel</UiLabel></button><button className="btn primary" disabled={!fieldPicker.selected.length} onClick={() => {
      setItems((current) => current.map((item) => describePath(item.object) === describePath(fieldPicker.object) ? { ...item, columns: fieldPicker.selected.length === fieldPicker.columns.length ? undefined : fieldPicker.columns.filter((column) => fieldPicker.selected.includes(column)) } : item));
      setFieldPicker(null);
    }}><UiLabel>Apply</UiLabel></button></>}>
      <div className="col table-export-table-list">{fieldPicker.columns.map((column) => <label key={column} className="check"><input type="checkbox" checked={fieldPicker.selected.includes(column)} onChange={(event) => setFieldPicker((current) => current && ({ ...current, selected: event.target.checked ? [...current.selected, column] : current.selected.filter((name) => name !== column) }))} />{column}</label>)}</div>
    </Modal>}
    {customize && <Modal narrow title="Customize file name" onClose={() => setCustomize(false)} footer={<><span className="spacer" /><button className="btn" onClick={() => setCustomize(false)}><UiLabel>Cancel</UiLabel></button><button className="btn primary" onClick={() => { setPattern(draftPattern); setFileName(tableFileName(draftPattern, context)); setCustomize(false); }}><UiLabel>Apply</UiLabel></button></>}>
      <div className="col"><label><UiLabel>Pattern</UiLabel><input className="input" autoFocus style={{ width: '100%', marginTop: 6 }} value={draftPattern} onChange={(event) => setDraftPattern(event.target.value)} /></label><span className="muted small"><AppMessage id="tableExportDialog.typeANameOrInsertPatternsBelowRemove" /></span><div className="filename-patterns">{FILE_NAME_TOKENS.map((token) => <button className="btn small" key={token} onClick={() => setDraftPattern((value) => value + `{${token}}`)}>{token === 'monthPretty' ? 'month pretty' : token}</button>)}{['_', '-', ' ', '.'].map((separator) => <button className="btn small" key={separator} onClick={() => setDraftPattern((value) => value + separator)}>{separator === ' ' ? <UiLabel>space</UiLabel> : separator}</button>)}</div><div className="banner"><span className="muted"><UiLabel>Preview</UiLabel></span> {tableFileName(draftPattern, context)}{extension ? "." + extension : ""}</div></div>
    </Modal>}
  </>;
}
