import { UiLabel } from './LocalizedText';
import { trackTransfer } from '../background-transfer';
import { useEffect, useRef, useState } from 'react';
import { ctxForObject, describePath, type ErrorInfo, type ObjectPath } from '@earthql/core';
import { TABLE_IMPORT_LIMIT_MIB, type ExportProgress, type TableImportFormat, type TableImportPreview, type TableImportResult } from '../../../shared/api';
import { api, errorInfo } from '../api';
import { useAppMessage } from '../app-language';
import { useApp } from '../store';
import { objectHasUnsavedChanges } from '../unsaved-changes';
import { ErrorView, Modal, Spinner } from './common';

export function TableImportDialog({ profileId, object, format, onClose }: { profileId: string; object: ObjectPath; format: TableImportFormat; onClose: () => void }) {
  const text = useAppMessage();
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
      <button className="btn" disabled={stopping} onClick={() => void stop()}><UiLabel>{stopping ? 'Stopping…' : 'Stop import'}</UiLabel></button>
      <span className="spacer" />
      <button className="btn" disabled={stopping} onClick={toBackground}><UiLabel>Run in Background</UiLabel></button>
    </> : <>
      <span className="spacer" />
      <button className="btn" disabled={reading} onClick={onClose}><UiLabel>{result ? 'Close' : 'Cancel'}</UiLabel></button>
      {preview && !result && <button className="btn primary" disabled={reading || unsaved || unverified || (format !== 'sql' && invalidMapping)} onClick={() => void run()}><UiLabel>Import</UiLabel> {format === 'sql' ? `${preview.statements} statements` : `${preview.rows.toLocaleString()} rows`}</button>}
    </>}
  </>}>
    <div className="col table-import-content">
      <div><span className="muted"><UiLabel>{format === 'sql' ? 'Execution context' : 'Target'}</UiLabel></span> <b>{format === 'sql' ? [connectionName, describePath(context) || name].filter(Boolean).join(' · ') : describePath(object)}</b></div>
      {format === 'csv' && !preview && <div className="row"><label><UiLabel>Delimiter</UiLabel> <select className="select" disabled={reading} value={delimiter} onChange={(event) => setDelimiter(event.target.value)}><option value=","><UiLabel>Comma (,)</UiLabel></option><option value=";"><UiLabel>Semicolon (;)</UiLabel></option><option value={'\t'}><UiLabel>Tab</UiLabel></option><option value="|"><UiLabel>Pipe (|)</UiLabel></option></select></label><label className="check"><input type="checkbox" checked={headers} disabled={reading} onChange={(event) => setHeaders(event.target.checked)} /><UiLabel>First row contains field names</UiLabel></label></div>}
      <div className="row"><button className="btn" disabled={busy || reading} onClick={() => void chooseFile()}>{reading ? <Spinner /> : null}<UiLabel>{preview ? 'Choose another file…' : 'Choose file…'}</UiLabel></button><span className="muted">{preview?.fileName ?? <UiLabel>{format === 'sql' ? 'UTF-8 · SQL or GZIP · Streaming import' : `UTF-8 · Up to ${TABLE_IMPORT_LIMIT_MIB[format]} MiB per file`}</UiLabel>}</span></div>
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
        <b>Map fields · {preview.rows.toLocaleString()} rows</b>
        <div className="table-import-mapping"><table className="list"><thead><tr><th><UiLabel>Source field</UiLabel></th><th><UiLabel>Target column</UiLabel></th></tr></thead><tbody>{preview.columns.map((column) => <tr key={column}><td>{column}</td><td><select className="select" aria-label={`Map ${column}`} disabled={busy || !!result} value={mapping[column] ?? ''} onChange={(event) => setMapping((current) => ({ ...current, [column]: event.target.value }))}><option value=""><UiLabel>Skip field</UiLabel></option>{preview.targetColumns.filter((target) => !target.generated).map((target) => <option key={target.name} value={target.name}>{target.name} ({target.type})</option>)}</select></td></tr>)}</tbody></table></div>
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
        <div className="banner">
          {preview.mysqlSource && preview.mysqlSource !== object.database && <div>{text('tableImportDialog.databaseReferencesWillUseInPlaceOf', { target: object.database ?? '', source: preview.mysqlSource })}</div>}
          {text('tableImportDialog.sqlStatementsWillRunAgainstTheTablesNamed', { count: preview.statements ?? 0 })}
          {preview.atomic
            ? text('tableImportDialog.theImportCommitsAfterAllStatementsSucceedErrors')
            : text('tableImportDialog.andCanDropExistingTablesCompletedStatementsRemain')}
        </div>
        <pre className="table-import-sql">{preview.sqlPreview}</pre>
        {(preview.sqlPreview?.length ?? 0) >= 20000 && <span className="muted small">{text('tableImportDialog.showingTheFirst20000CharactersTheEntire')}</span>}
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
      {(error || result?.error) && <ErrorView error={(error ?? result?.error)!} />}
    </div>
  </Modal>;
}
