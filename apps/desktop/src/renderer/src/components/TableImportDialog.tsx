import { UiLabel } from './LocalizedText';
import { trackTransfer } from '../background-transfer';
import { useEffect, useRef, useState } from 'react';
import { ctxForObject, describePath, type ErrorInfo, type ObjectPath, type TreeNode } from '@earthql/core';
import { TABLE_IMPORT_LIMIT_MIB, type ExportProgress, type TableImportFormat, type TableImportMatch, type TableImportInsertMode, type TableImportOptions, type TableImportPreview, type TableImportResult } from '../../../shared/api';
import { api, errorInfo } from '../api';
import { useAppMessage } from '../app-language';
import { useApp } from '../store';
import { objectHasUnsavedChanges } from '../unsaved-changes';
import { ErrorView, Modal, Spinner } from './common';
import { matchImportColumns } from '../table-import-mapping';

export function TableImportDialog({ profileId, object: initialObject, format, onClose }: { profileId: string; object: ObjectPath; format: TableImportFormat; onClose: () => void }) {
  const text = useAppMessage();
  const backgroundToken = useRef<string | null>(null);
  const inFlight = useRef<Promise<TableImportResult> | null>(null);
  const [object, setObject] = useState(initialObject);
  const [targets, setTargets] = useState<ObjectPath[]>(initialObject.name ? [initialObject] : []);
  const [createNew, setCreateNew] = useState<TableImportOptions['createNew']>(initialObject.name ? undefined : 'infer');
  const [newTableName, setNewTableName] = useState('');
  const [createColumnTypes, setCreateColumnTypes] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<TableImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [delimiter, setDelimiter] = useState(',');
  const [headers, setHeaders] = useState(true);
  const [quoteCharacter, setQuoteCharacter] = useState('"');
  const [decimal, setDecimal] = useState<'.' | ','>('.');
  const [encoding, setEncoding] = useState('utf-8');
  const [csvNulls, setCsvNulls] = useState<TableImportOptions['csvNulls']>('literal');
  const [strategy, setStrategy] = useState<TableImportMatch>('name-order');
  const [customDelimiter, setCustomDelimiter] = useState(false);
  const [customQuote, setCustomQuote] = useState(false);
  const [insertMode, setInsertMode] = useState<TableImportInsertMode>('stop');
  const [ignoreSqlErrors, setIgnoreSqlErrors] = useState(false);
  const driver = useApp((state) => state.profiles.find(({ profile }) => profile.id === profileId)?.profile.driver);
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [result, setResult] = useState<TableImportResult | null>(null);
  const { name, ...context } = object;
  const connectionName = useApp((state) => state.profiles.find(({ profile }) => profile.id === profileId)?.profile.name);
  const unsaved = useApp((state) => !createNew && !!object.name && objectHasUnsavedChanges(state.tabs, state.gridDrafts, profileId, object, 'table'));
  useEffect(() => {
    if (format === 'sql') return;
    let current = true;
    const parent: TreeNode | null = initialObject.schema ? { kind: 'schema', name: initialObject.schema, path: { database: initialObject.database, catalog: initialObject.catalog }, hasChildren: true }
      : initialObject.database ? { kind: 'database', name: initialObject.database, path: { catalog: initialObject.catalog }, hasChildren: true }
      : null;
    void api.meta.children(profileId, parent).then((nodes) => {
      if (!current) return;
      const tables = nodes.filter((node) => node.kind === 'table').map((node) => node.path as ObjectPath);
      if (initialObject.name && !tables.some((table) => describePath(table) === describePath(initialObject))) tables.push(initialObject);
      setTargets(tables);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [profileId, initialObject, format]);
  useEffect(() => {
    if (!preview) return;
    const off = api.exports.onProgress((update) => { if (update.exportId === preview.token) setProgress(update); });
    return () => { off(); if (backgroundToken.current !== preview.token && !inFlight.current) void api.tableFiles.release(preview.token); };
  }, [preview]);
  async function chooseFile() {
    setReading(true); setError(null);
    try {
      const chosen = await api.tableFiles.read(profileId, object, format, { delimiter, headers, quoteCharacter, encoding, csvNulls, createNew, decimal });
      if (!chosen) return;
      setResult(null);
      setProgress(null);
      setPreview(chosen);
      setNewTableName(chosen.newTable?.name ?? '');
      setCreateColumnTypes(Object.fromEntries(chosen.targetColumns.map((column) => [column.name, column.type])));
      setMapping(matchImportColumns(chosen.columns, chosen.targetColumns, chosen.newTable ? 'name' : format === 'csv' && !headers ? 'order' : strategy));
      if (format === 'csv' && !headers) setStrategy('order');
    } catch (error) {
      setPreview(null);
      setResult(null);
      setError(errorInfo(error));
    }
    finally { setReading(false); }
  }
  const destination = preview?.sqlDestination;
  const unverified = format === 'sql' && !!preview && (!destination || destination.profileId !== profileId
    || destination.database !== object.database || destination.schema !== object.schema || destination.catalog !== object.catalog);

  async function run() {
    if (!preview || inFlight.current || unsaved || unverified || (preview.newTable && !newTableName.trim())) return;
    setBusy(true);
    setStopping(false);
    setError(null);
    const { token } = preview;
    setProgress({ exportId: token, rows: 0, done: false, ...(format === 'sql' ? { statements: 0, totalStatements: preview.statements } : { total: preview.rows }) });
    const running = api.tableFiles.import(token, mapping, emptyAsNull, { insertMode, ignoreSqlErrors, createColumnTypes, newTableName }).catch((cause): TableImportResult => ({
      status: 'error', rows: 0, error: errorInfo(cause),
    })).then((response) => {
      if (response.createdTable || response.rows || (response.statements ?? 0) > 0 || (format === 'sql' && response.status === 'outcome_unknown')) {
        const state = useApp.getState();
        state.refreshTree(profileId, ctxForObject(object));
        for (const tab of state.tabs) if (tab.profileId === profileId && tab.kind === 'table' && (format === 'sql' || describePath(tab.object) === describePath(response.createdTable ?? object))) state.refreshTab(tab.id, true);
      }
      return response;
    }).finally(() => api.tableFiles.release(token).catch(() => undefined));
    inFlight.current = running;
    const outcome = await running;
    inFlight.current = null;
    if (backgroundToken.current === token) return;
    setResult(outcome);
    setBusy(false);
    setStopping(false);
  }

  function toBackground() {
    if (!preview || !inFlight.current) return;
    const { token } = preview;
    backgroundToken.current = token;
    void trackTransfer(token, 'Import', describePath(object), inFlight.current, () => api.tableFiles.cancel(token), undefined, progress ?? undefined);
    onClose();
  }
  async function stop() {
    if (!preview || stopping) return;
    setStopping(true);
    try { await api.tableFiles.cancel(preview.token); }
    catch (cause) { setError(errorInfo(cause)); setStopping(false); }
  }
  const mapped = Object.values(mapping).filter(Boolean);
  const invalidMapping = !mapped.length || new Set(mapped).size !== mapped.length;
  return <Modal title={`Import ${format === 'sql' ? 'SQL dump' : format.toUpperCase()}`} onClose={() => { if (!busy && !reading) onClose(); }} footer={<>
    {busy ? <>
      <button className="btn" disabled={stopping} onClick={() => void stop()}><UiLabel>{stopping ? 'Stopping…' : 'Stop import'}</UiLabel></button>
      <span className="spacer" />
      <button className="btn" disabled={stopping} onClick={toBackground}><UiLabel>Run in Background</UiLabel></button>
    </> : <>
      <span className="spacer" />
      <button className="btn" disabled={reading} onClick={onClose}><UiLabel>{result ? 'Close' : 'Cancel'}</UiLabel></button>
      {preview && !result && <button className="btn primary" disabled={reading || unsaved || unverified || (format !== 'sql' && invalidMapping) || (!!preview.newTable && !newTableName.trim())} onClick={() => void run()}><UiLabel>Import</UiLabel> {format === 'sql' ? `${preview.statements} statements` : `${preview.rows.toLocaleString()} rows`}</button>}
    </>}
  </>}>
    <div className="col table-import-content">
      <div><span className="muted"><UiLabel>{format === 'sql' ? 'Execution context' : 'Target'}</UiLabel></span> <b>{format === 'sql' ? [connectionName, describePath(context) || name].filter(Boolean).join(' · ') : describePath(preview?.newTable ? { ...preview.newTable, name: newTableName } : object)}</b></div>
      {format !== 'sql' && !preview && <label><UiLabel>Destination table</UiLabel> <select className="select" disabled={reading} value={createNew ? 'new:' + createNew : describePath(object)} onChange={(event) => {
        if (event.target.value === 'new:infer' || event.target.value === 'new:text') { setCreateNew(event.target.value === 'new:infer' ? 'infer' : 'text'); return; }
        const target = targets.find((table) => describePath(table) === event.target.value);
        if (target) { setObject(target); setCreateNew(undefined); }
      }}><optgroup label="Existing tables">{targets.map((table) => <option key={describePath(table)} value={describePath(table)}>{table.name}</option>)}</optgroup><optgroup label="Create new table"><option value="new:infer"><UiLabel>Create new table (detect types)</UiLabel></option><option value="new:text"><UiLabel>Create new table (all text)</UiLabel></option></optgroup></select></label>}
      {!preview && <>
        <div className="row"><label><UiLabel>Encoding</UiLabel> <select className="select" disabled={reading} value={encoding} onChange={(event) => setEncoding(event.target.value)}>
          <option value="utf-8">UTF-8</option><option value="macintosh">macOS Roman</option><option value="windows-1252">Windows-1252</option><option value="windows-874">Windows-874 (Thai)</option><option value="utf-16le">UTF-16 LE</option><option value="utf-16be">UTF-16 BE</option><option value="shift_jis">Shift JIS</option><option value="gb18030">GB18030</option><option value="big5">Big5</option><option value="euc-kr">EUC-KR</option>
        </select></label></div>
        {format === 'csv' && <>
          <div className="row">
            <label><UiLabel>Delimiter</UiLabel> <select className="select" disabled={reading} value={customDelimiter ? 'custom' : delimiter} onChange={(event) => { setCustomDelimiter(event.target.value === 'custom'); setDelimiter(event.target.value === 'custom' ? '|' : event.target.value); }}>
              <option value=","><UiLabel>Comma (,)</UiLabel></option><option value=";"><UiLabel>Semicolon (;)</UiLabel></option><option value={'\t'}><UiLabel>Tab</UiLabel></option><option value="|"><UiLabel>Pipe (|)</UiLabel></option><option value="custom"><UiLabel>Custom</UiLabel></option>
            </select></label>
            {customDelimiter && <input className="input" aria-label="Custom delimiter" value={delimiter} onChange={(event) => setDelimiter(event.target.value)} disabled={reading} size={2} />}
            <label><UiLabel>Quote</UiLabel> <select className="select" disabled={reading} value={customQuote ? 'custom' : quoteCharacter} onChange={(event) => { setCustomQuote(event.target.value === 'custom'); setQuoteCharacter(event.target.value === 'custom' ? '~' : event.target.value); }}>
              <option value={'"'}>"</option><option value="'">'</option><option value="custom"><UiLabel>Custom</UiLabel></option>
            </select></label>
            {customQuote && <input className="input" aria-label="Custom quote" value={quoteCharacter} onChange={(event) => setQuoteCharacter(event.target.value)} disabled={reading} size={2} />}
            <label className="check"><input type="checkbox" checked={headers} disabled={reading} onChange={(event) => setHeaders(event.target.checked)} /><UiLabel>First row contains field names</UiLabel></label>
          </div>
          <label><UiLabel>Decimal</UiLabel> <select className="select" disabled={reading} value={decimal} onChange={(event) => setDecimal(event.target.value as '.' | ',')}><option value=".">.</option><option value=",">,</option></select></label>
          <label><UiLabel>Unquoted NULL values</UiLabel> <select className="select" disabled={reading} value={csvNulls} onChange={(event) => setCsvNulls(event.target.value as TableImportOptions['csvNulls'])}>
            <option value="both"><UiLabel>Empty field or NULL</UiLabel></option><option value="empty"><UiLabel>Empty field</UiLabel></option><option value="literal">NULL</option><option value="none"><UiLabel>Keep as text</UiLabel></option>
          </select></label>
          <span className="muted small">{text('tableImportDialog.tablePlusCsvNulls')}</span>
        </>}
      </>}
      <div className="row"><button className="btn" disabled={busy || reading} onClick={() => void chooseFile()}>{reading ? <Spinner /> : null}<UiLabel>{preview ? 'Choose another file…' : 'Choose file…'}</UiLabel></button><span className="muted">{preview?.fileName ?? <UiLabel>{format === 'sql' ? 'SQL or GZIP · Streaming import' : `Up to ${TABLE_IMPORT_LIMIT_MIB[format]} MiB per file`}</UiLabel>}</span></div>
      {preview && !busy && !result && <button className="btn" onClick={() => { setPreview(null); setMapping({}); }}><UiLabel>Change file settings…</UiLabel></button>}
      {unverified && <div className="banner" role="alert">{text('tableImportDialog.theImportEngineCouldNotVerifyThisDestination')}</div>}
      {unsaved && <div className="banner">{text('tableImportDialog.saveOrDiscardThisTableSUnsavedCell')}</div>}
      {busy && progress && <div className="export-progress" role="status">
        <div className="export-progress-row"><Spinner /><span>{format === 'sql'
          ? `${(progress.statements ?? 0).toLocaleString()} / ${(progress.totalStatements ?? preview?.statements ?? 0).toLocaleString()} statements · ${progress.rows.toLocaleString()} rows`
          : `${progress.rows.toLocaleString()} / ${(progress.total ?? preview?.rows ?? 0).toLocaleString()} rows ${preview?.atomic ? 'processed' : 'imported'}`}</span></div>
        <progress className="export-progress-bar" aria-label="Import progress"
          value={progress.statements ?? progress.rows} max={Math.max(1, progress.totalStatements ?? progress.total ?? 1)} />
      </div>}
      {preview && !busy && !result && format !== 'sql' && <>
        {preview.newTable && <label><UiLabel>Table name</UiLabel> <input className="input" value={newTableName} onChange={(event) => setNewTableName(event.target.value)} /></label>}
        <div className="row"><b>Map fields · {preview.rows.toLocaleString()} rows</b><span className="spacer" />{!preview.newTable && <label><UiLabel>Matching strategy</UiLabel> <select className="select" value={strategy} onChange={(event) => {
          const next = event.target.value as TableImportMatch;
          setStrategy(next); setMapping(matchImportColumns(preview.columns, preview.targetColumns, next));
        }}>
          <option value="name-order"><UiLabel>By name and order</UiLabel></option><option value="name"><UiLabel>By name</UiLabel></option><option value="order"><UiLabel>By order</UiLabel></option><option value="name-insensitive"><UiLabel>By name (case-insensitive)</UiLabel></option><option value="name-order-insensitive"><UiLabel>By name and order (case-insensitive)</UiLabel></option>
        </select></label>}</div>
        <div className="table-import-mapping"><table className="list"><thead><tr><th><UiLabel>Source field</UiLabel></th><th><UiLabel>Target column</UiLabel></th>{preview.newTable && <th><UiLabel>Data type</UiLabel></th>}</tr></thead><tbody>{preview.columns.map((column) => <tr key={column}><td>{column}</td><td><select className="select" aria-label={`Map ${column}`} disabled={busy || !!result} value={mapping[column] ?? ''} onChange={(event) => setMapping((current) => ({ ...current, [column]: event.target.value }))}><option value=""><UiLabel>Skip field</UiLabel></option>{preview.targetColumns.filter((target) => !target.generated).map((target) => <option key={target.name} value={target.name}>{target.name} ({target.type})</option>)}</select></td>{preview.newTable && <td><input className="input" aria-label={'Type for ' + column} disabled={!mapping[column]} value={createColumnTypes[mapping[column]] ?? ''} onChange={(event) => setCreateColumnTypes((current) => ({ ...current, [mapping[column]]: event.target.value }))} /></td>}</tr>)}</tbody></table></div>
        {!preview.newTable && (driver === 'mysql' || driver === 'postgres') && <label><UiLabel>Insert option</UiLabel> <select className="select" value={insertMode} onChange={(event) => setInsertMode(event.target.value as TableImportInsertMode)}>
          <option value="stop"><UiLabel>Stop on error</UiLabel></option><option value="update"><UiLabel>Update on duplicate</UiLabel></option>{driver === 'mysql' && <option value="replace"><UiLabel>Replace</UiLabel></option>}
        </select></label>}
        <label className="check"><input type="checkbox" checked={emptyAsNull} disabled={busy || !!result} onChange={(event) => setEmptyAsNull(event.target.checked)} /><UiLabel>Treat empty strings as NULL</UiLabel></label>
        {new Set(mapped).size !== mapped.length && <div style={{ color: 'var(--danger)' }}><UiLabel>Each target column can only be mapped once.</UiLabel></div>}
        <span className="muted small">
          {text('tableImportDialog.unmappedTargetColumnsUseDatabaseDefaults')}
          {preview.atomic
            ? text('tableImportDialog.allBatchesAreCommittedTogetherErrorsOrCancellation')
            : text('tableImportDialog.completedBatchesRemainIfALaterBatchFails')}
        </span>
        <b>Preview · first {preview.sample.length} rows</b>
        <div className="table-import-preview"><table className="list"><thead><tr>{preview.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{preview.sample.map((row, index) => <tr key={index}>{row.map((value, cell) => <td key={cell}>{value === null ? <span className="muted">NULL</span> : value}</td>)}</tr>)}</tbody></table></div>
      </>}
      {preview && !busy && !result && format === 'sql' && <>
        <label className="check"><input type="checkbox" checked={ignoreSqlErrors} onChange={(event) => setIgnoreSqlErrors(event.target.checked)} /><UiLabel>Ignore errors and continue</UiLabel></label>
        <div className="banner">
          {preview.mysqlSource && preview.mysqlSource !== object.database && <div>{text('tableImportDialog.databaseReferencesWillUseInPlaceOf', { target: object.database ?? '', source: preview.mysqlSource })}</div>}
          {text('tableImportDialog.sqlStatementsWillRunAgainstTheTablesNamed', { count: preview.statements ?? 0 })}
          {preview.atomic && !ignoreSqlErrors
            ? text('tableImportDialog.theImportCommitsAfterAllStatementsSucceedErrors')
            : text('tableImportDialog.andCanDropExistingTablesCompletedStatementsRemain')}
        </div>
        <pre className="table-import-sql">{preview.sqlPreview}</pre>
        {(preview.sqlPreview?.length ?? 0) >= 100000 && <span className="muted small">{text('tableImportDialog.showingTheFirst100000CharactersTheEntire')}</span>}
      </>}
      {result?.status === 'ok' && <div className="banner" role="status"><UiLabel>{`Import completed · ${result.rows.toLocaleString()} rows${result.statements !== undefined ? ` · ${result.statements.toLocaleString()} statements` : ''}`}</UiLabel></div>}
      {result && result.status !== 'ok' && <div className="banner" role="status">
        {result.status === 'outcome_unknown'
          ? text('tableImportDialog.theLastOperationSOutcomeIsUnknownCheck')
          : result.status === 'cancelled'
            ? text('tableImportDialog.importStopped')
            : text('tableImportDialog.importStoppedAtAnError')}
        {' '}{text('tableImportDialog.rowsWereConfirmedImported', { count: result.rows.toLocaleString() })}
        {result.statements !== undefined && text('tableImportDialog.statementsCompleted', { count: result.statements })}
        {text('tableImportDialog.chooseTheFileAgainToStartANew')}
      </div>}
      {result?.createdTable && <div className="banner"><UiLabel>Created table</UiLabel> {describePath(result.createdTable)}</div>}
      {!!result?.failedStatements && <div className="col"><b>Import completed with {result.failedStatements} failed statements</b>{result.failures?.map(({ statement, error }) => <div key={statement}>Statement {statement}: {error.message}</div>)}</div>}
      {(error || result?.error) && <ErrorView error={(error ?? result?.error)!} />}
    </div>
  </Modal>;
}
