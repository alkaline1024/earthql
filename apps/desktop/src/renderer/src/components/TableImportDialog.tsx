import { trackTransfer } from '../background-transfer';
import { useEffect, useRef, useState } from 'react';
import { ctxForObject, describePath, type ErrorInfo, type ObjectPath } from '@earthql/core';
import { TABLE_IMPORT_LIMIT_MIB, type ExportProgress, type TableImportFormat, type TableImportPreview, type TableImportResult } from '../../../shared/api';
import { api, errorInfo } from '../api';
import { useApp } from '../store';
import { objectHasUnsavedChanges } from '../unsaved-changes';
import { ErrorView, Modal, Spinner } from './common';

export function TableImportDialog({ profileId, object, format, onClose }: { profileId: string; object: ObjectPath; format: TableImportFormat; onClose: () => void }) {
  const backgroundToken = useRef<string | null>(null);
  const inFlight = useRef<Promise<TableImportResult> | null>(null);
  const [preview, setPreview] = useState<TableImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [delimiter, setDelimiter] = useState(',');
  const [headers, setHeaders] = useState(true);
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [result, setResult] = useState<TableImportResult | null>(null);
  const { name, ...context } = object;
  const connectionName = useApp((state) => state.profiles.find(({ profile }) => profile.id === profileId)?.profile.name);
  const unsaved = useApp((state) => objectHasUnsavedChanges(state.tabs, state.gridDrafts, profileId, object, 'table'));
  useEffect(() => {
    if (!preview) return;
    const off = api.exports.onProgress((update) => { if (update.exportId === preview.token) setProgress(update); });
    return () => { off(); if (backgroundToken.current !== preview.token && !inFlight.current) void api.tableFiles.release(preview.token); };
  }, [preview]);
  async function chooseFile() {
    setReading(true); setError(null);
    try {
      const chosen = await api.tableFiles.read(profileId, object, format, { delimiter, headers });
      if (!chosen) return;
      setResult(null);
      setProgress(null);
      setPreview(chosen);
      setMapping(Object.fromEntries(chosen.columns.map((name, index) => {
        const match = chosen.targetColumns.find((column) => column.name === name && !column.generated)
          ?? (!headers && format === 'csv' ? chosen.targetColumns.filter((column) => !column.generated)[index] : undefined);
        return [name, match?.name ?? ''];
      })));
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
    if (!preview || inFlight.current || unsaved || unverified) return;
    setBusy(true);
    setStopping(false);
    setError(null);
    const { token } = preview;
    setProgress({ exportId: token, rows: 0, done: false, ...(format === 'sql' ? { statements: 0, totalStatements: preview.statements } : { total: preview.rows }) });
    const running = api.tableFiles.import(token, mapping, emptyAsNull).catch((cause): TableImportResult => ({
      status: 'error', rows: 0, error: errorInfo(cause),
    })).then((response) => {
      if (response.rows || (response.statements ?? 0) > 0 || (format === 'sql' && response.status === 'outcome_unknown')) {
        const state = useApp.getState();
        state.refreshTree(profileId, ctxForObject(object));
        for (const tab of state.tabs) if (tab.profileId === profileId && tab.kind === 'table' && (format === 'sql' || describePath(tab.object) === describePath(object))) state.refreshTab(tab.id, true);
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
      <button className="btn" disabled={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Stop import'}</button>
      <span className="spacer" />
      <button className="btn" disabled={stopping} onClick={toBackground}>Run in Background</button>
    </> : <>
      <span className="spacer" />
      <button className="btn" disabled={reading} onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
      {preview && !result && <button className="btn primary" disabled={reading || unsaved || unverified || (format !== 'sql' && invalidMapping)} onClick={() => void run()}>Import {format === 'sql' ? `${preview.statements} statements` : `${preview.rows.toLocaleString()} rows`}</button>}
    </>}
  </>}>
    <div className="col table-import-content">
      <div><span className="muted">{format === 'sql' ? 'Execution context' : 'Target'}</span> <b>{format === 'sql' ? [connectionName, describePath(context) || name].filter(Boolean).join(' · ') : describePath(object)}</b></div>
      {format === 'csv' && !preview && <div className="row"><label>Delimiter <select className="select" disabled={reading} value={delimiter} onChange={(event) => setDelimiter(event.target.value)}><option value=",">Comma (,)</option><option value=";">Semicolon (;)</option><option value={'\t'}>Tab</option><option value="|">Pipe (|)</option></select></label><label className="check"><input type="checkbox" checked={headers} disabled={reading} onChange={(event) => setHeaders(event.target.checked)} />First row contains field names</label></div>}
      <div className="row"><button className="btn" disabled={busy || reading} onClick={() => void chooseFile()}>{reading ? <Spinner /> : null}{preview ? 'Choose another file…' : 'Choose file…'}</button><span className="muted">{preview?.fileName ?? (format === 'sql' ? 'UTF-8 · SQL or GZIP · Streaming import' : `UTF-8 · Up to ${TABLE_IMPORT_LIMIT_MIB[format]} MiB per file`)}</span></div>
      {unverified && <div className="banner" role="alert">The import engine could not verify this destination. Restart EarthQL with the updated build and choose the file again.</div>}
      {unsaved && <div className="banner">Save or discard this table’s unsaved cell changes before importing.</div>}
      {busy && progress && <div className="export-progress" role="status">
        <div className="export-progress-row"><Spinner /><span>{format === 'sql'
          ? `${(progress.statements ?? 0).toLocaleString()} / ${(progress.totalStatements ?? preview?.statements ?? 0).toLocaleString()} statements · ${progress.rows.toLocaleString()} rows`
          : `${progress.rows.toLocaleString()} / ${(progress.total ?? preview?.rows ?? 0).toLocaleString()} rows ${preview?.atomic ? 'processed' : 'imported'}`}</span></div>
        <progress className="export-progress-bar" aria-label="Import progress"
          value={progress.statements ?? progress.rows} max={Math.max(1, progress.totalStatements ?? progress.total ?? 1)} />
      </div>}
      {preview && !busy && !result && format !== 'sql' && <>
        <b>Map fields · {preview.rows.toLocaleString()} rows</b>
        <div className="table-import-mapping"><table className="list"><thead><tr><th>Source field</th><th>Target column</th></tr></thead><tbody>{preview.columns.map((column) => <tr key={column}><td>{column}</td><td><select className="select" aria-label={`Map ${column}`} disabled={busy || !!result} value={mapping[column] ?? ''} onChange={(event) => setMapping((current) => ({ ...current, [column]: event.target.value }))}><option value="">Skip field</option>{preview.targetColumns.filter((target) => !target.generated).map((target) => <option key={target.name} value={target.name}>{target.name} ({target.type})</option>)}</select></td></tr>)}</tbody></table></div>
        <label className="check"><input type="checkbox" checked={emptyAsNull} disabled={busy || !!result} onChange={(event) => setEmptyAsNull(event.target.checked)} />Treat empty strings as NULL</label>
        {new Set(mapped).size !== mapped.length && <div style={{ color: 'var(--danger)' }}>Each target column can only be mapped once.</div>}
        <span className="muted small">Unmapped target columns use database defaults. {preview.atomic ? 'All batches are committed together. Errors or cancellation before commit roll back the import.' : 'Completed batches remain if a later batch fails or the import is stopped.'}</span>
        <b>Preview · first {preview.sample.length} rows</b>
        <div className="table-import-preview"><table className="list"><thead><tr>{preview.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{preview.sample.map((row, index) => <tr key={index}>{row.map((value, cell) => <td key={cell}>{value === null ? <span className="muted">NULL</span> : value}</td>)}</tr>)}</tbody></table></div>
      </>}
      {preview && !busy && !result && format === 'sql' && <><div className="banner">{preview.mysqlSource && preview.mysqlSource !== object.database && <div>Database references will use <b>{object.database}</b> in place of <b>{preview.mysqlSource}</b>.</div>}{preview.statements} SQL statements will run against the tables named in the dump{preview.atomic ? '. The import commits after all statements succeed. Errors or cancellation before commit roll back the import.' : ' and can drop existing tables. Completed statements remain if a later statement fails.'}</div><pre className="table-import-sql">{preview.sqlPreview}</pre>{(preview.sqlPreview?.length ?? 0) >= 20000 && <span className="muted small">Showing the first 20,000 characters. The entire file will be executed.</span>}</>}
      {result?.status === 'ok' && <div className="banner" role="status">Import completed · {result.rows.toLocaleString()} rows{result.statements !== undefined ? ` · ${result.statements.toLocaleString()} statements` : ''}</div>}
      {result && result.status !== 'ok' && <div className="banner">{result.status === 'outcome_unknown' ? 'The last operation’s outcome is unknown. Check the database before importing again.' : result.status === 'cancelled' ? 'Import stopped.' : 'Import stopped at an error.'} {result.rows.toLocaleString()} rows were confirmed imported{result.statements !== undefined ? `; ${result.statements} statements completed` : ''}. Choose the file again to start a new import.</div>}
      {(error || result?.error) && <ErrorView error={(error ?? result?.error)!} />}
    </div>
  </Modal>;
}
