import { AppMessage, RichAppMessage, UiLabel } from './LocalizedText';
import { useAppLanguage, useAppMessage } from '../app-language';
import { localizeUiText } from '../../../shared/ui-labels';
import { createPortal } from 'react-dom';
import { QueryLibrary } from './QueryLibrary';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  isReadOnlyStatement,
  cellToText,
  csvRows,
  splitStatements,
  statementAt,
  toCsv,
  toHtmlTable,
  toJsonRows,
  toMarkdownTable,
  toTsv,
  type CompletionSchema,
  type ErrorInfo,
  type ExecContext,
  type ObjectPath,
  type QueryPhase,
  type StatementResult,
  type TreeNode,
} from '@earthql/core';
import { GRID_COPY_FORMATS, effectiveAccelerator, matchesAccelerator } from '../../../shared/keybindings';
import type { RunResponse } from '../../../shared/api';
import { api, errorInfo, uid } from '../api';
import { LIMITS, NO_LIMIT, noteError, profileOf, useApp } from '../store';
import { writeClipboardHtml } from '../grid-clipboard';
import { formatSql, uglifySql } from '../sql-format';
import { explainStatement, formatPlanCell } from '../query-plan';
import { ContextBar } from './ContextBar';
import { ContextSubmenu } from './ContextSubmenu';
import { DataGrid } from './DataGrid';
import { MaterialIcon } from './MaterialIcon';
import { ExportDialog, type ExportOption } from './ExportDialog';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';
import { SplitButton, ToolbarDropdown } from './ToolbarMenu';
import { ErrorView, Spinner, categoryTitle, formatDuration, plural } from './common';
import { Kbd, Keys, useShortcuts } from './Shortcut';
import { LocalAiSqlEdit } from './LocalAiSqlEdit';
import { canApplyAiSql } from '../local-ai-sql-diff';
import { sqlFixPrompt, sqlRepairRange } from '../local-ai-fix';

const PHASE_TEXT: Record<QueryPhase, string> = {
  connecting: 'Connecting…',
  'waiting-warehouse': 'Waiting for the SQL warehouse (it may be starting)…',
  queued: 'Queued in the warehouse…',
  running: 'Running…',
  fetching: 'Fetching rows…',
};

interface RunState {
  runId: string;
  started: number;
  phase: QueryPhase;
  statementIndex: number;
  statements: number;
  cancel: 'none' | 'requesting' | 'requested' | 'failed';
}

export function SqlTab({
  tabId,
  profileId,
  initialSql,
  rowLimit,
  context,
  active,
  refreshVersion = 0,
}: {
  tabId: string;
  profileId: string;
  initialSql: string;
  rowLimit?: number;
  context: ExecContext;
  active: boolean;
  refreshVersion?: number;
}) {
  const conn = useApp((s) => s.connections[profileId]);
  const profile = profileOf(profileId)?.profile;
  const toast = useApp((s) => s.toast);
  const sqlRunDefault = useApp((s) => s.sqlRunDefault);
  const setSqlRunDefault = useApp((s) => s.setSqlRunDefault);
  const beautifyUppercase = useApp((s) => s.beautifyUppercase);
  const openSplit = useApp((s) => s.openSplit);
  const language = useAppLanguage((state) => state.language);
  const sc = useShortcuts();
  const message = useAppMessage();
  const editor = useRef<SqlEditorHandle | null>(null);
  const ctx = context;
  const defaultRowLimit = useApp((s) => s.defaultRowLimit);
  const [fallbackRowLimit] = useState(defaultRowLimit);
  const limit = rowLimit ?? fallbackRowLimit;
  const setSqlDraft = useApp((s) => s.setSqlDraft);
  const setCtx = (context: ExecContext) => setSqlDraft(tabId, { context });
  const setLimit = (rowLimit: number) => setSqlDraft(tabId, { rowLimit });
  const [aiEdit, setAiEdit] = useState<{ id: string; prompt?: string; sql?: string; context?: string; repairRange?: { start: number; end: number } }>();
  const aiEditButton = useRef<HTMLButtonElement>(null);
  const aiEditId = useId();
  useEffect(() => { if (!active) setAiEdit(undefined); }, [active]);
  const [schema, setSchema] = useState<CompletionSchema | null>(null);
  const columnLookups = useRef(new Map<string, Promise<string[]>>());
  const [run, setRun] = useState<RunState | null>(null);
  const [response, setResponse] = useState<RunResponse | null>(null);
  const [results, setResults] = useState<StatementResult[]>([]);
  const [activeResult, setActiveResult] = useState(0);
  const [lastRunMode, setLastRunMode] = useState<'current' | 'all' | 'explain'>('current');
  const [runError, setRunError] = useState<ErrorInfo | null>(null);
  const [runSnapshot, setRunSnapshot] = useState<{ sql: string; source: string; offset: number; context: string; profileId: string }>();
  const sidebarSection = useApp((s) => s.sidebarSection);
  const sidebarProfileId = useApp((s) => s.activeProfileId);
  const selectedTabId = useApp((s) => s.activeTabId);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [exporting, setExporting] = useState<StatementResult | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState<{ name: string; id?: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [editorHeight, setEditorHeight] = useState<number | null>(null);
  const [resultsCollapsed, setResultsCollapsed] = useState(false);
  const resultsId = useId();
  const resultFooter = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const runRef = useRef<RunState | null>(null);
  runRef.current = run;
  const [savedId, setSavedId] = useState<string | undefined>();

  // Autocomplete schema for this tab's connection and context.
  useEffect(() => {
    let alive = true;
    setSchema(null);
    columnLookups.current.clear();
    api.meta
      .completion(profileId, ctx)
      .then((s) => alive && setSchema(s))
      .catch(() => alive && setSchema(null));
    return () => {
      alive = false;
    };
  }, [profileId, ctx, refreshVersion]);

  useEffect(() => api.query.onPhase((e) => {
    if (runRef.current && e.runId === runRef.current.runId) setRun((r) => (r ? { ...r, phase: e.phase, statementIndex: e.statementIndex } : r));
  }), []);

  useEffect(() => {
    if (!run) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [run]);

  const closeCursors = useCallback((rs: StatementResult[]) => {
    for (const r of rs) if (r.cursorId) void api.query.closeCursor(r.cursorId);
  }, []);

  // Close open cursors when the tab goes away.
  const resultsRef = useRef(results);
  resultsRef.current = results;
  useEffect(() => () => closeCursors(resultsRef.current), [closeCursors]);

  const execute = useCallback(async (mode: 'current' | 'all' | 'explain') => {
    if (!profile || runRef.current) return;
    const original = editor.current?.getText() ?? '';
    const selection = editor.current?.getSelection() ?? '';
    let source = original;
    let offset = 0;
    if (selection.trim()) {
      source = selection;
      offset = editor.current?.getSelectionRange()?.from ?? 0;
    } else if (mode !== 'all') {
      const cursor = editor.current?.getCursor() ?? 0;
      const statement = statementAt(splitStatements(original, profile.driver), cursor);
      if (statement) {
        source = statement.sql;
        offset = statement.start;
      }
    }
    if (!source.trim()) return;
    let text = source;
    if (mode === 'explain') {
      try { text = explainStatement(text, profile.driver); }
      catch (error) { toast('error', errorInfo(error).message); return; }
    }
    const statements = splitStatements(text, profile.driver).length;
    if (statements === 0) return;
    setRunSnapshot({ sql: original, source, offset,
      context: JSON.stringify([profile.driver, ctx.catalog, ctx.database, ctx.schema]), profileId });
    closeCursors(results);
    setLastRunMode(mode);
    const runId = uid();
    useApp.getState().setWorkspaceOperation(runId, true);
    setRun({ runId, started: Date.now(), phase: 'connecting', statementIndex: 0, statements, cancel: 'none' });
    setRunError(null);
    try {
      const res = mode === 'explain' && profile.driver === 'mssql'
        ? await api.query.explain(profileId, runId, text, ctx, limit)
        : await api.query.run(profileId, runId, text, ctx, limit);
      setResponse(res);
      setResults(res.results);
      // Show the first failed / cancelled statement, else the last one with rows, else the last.
      const failed = res.results.findIndex((r) => r.status !== 'ok' && r.status !== 'skipped');
      const lastRows = [...res.results].reverse().findIndex((r) => r.columns);
      setActiveResult(failed >= 0 ? failed : lastRows >= 0 ? res.results.length - 1 - lastRows : res.results.length - 1);
      for (const r of res.results) if (r.error) noteError(profileId, r.error);
    } catch (e) {
      const info = errorInfo(e);
      noteError(profileId, info);
      setRunError(info);
      setResults([]);
      setResponse(null);
    } finally {
      useApp.getState().setWorkspaceOperation(runId, false);
      setRun(null);
      setHistoryVersion((v) => v + 1);
    }
  }, [profile, profileId, ctx, limit, results, closeCursors, toast]);

  const cancel = useCallback(async () => {
    const r = runRef.current;
    if (!r) return;
    setRun((x) => (x ? { ...x, cancel: 'requesting' } : x));
    const res = await api.query.cancel(r.runId).catch(() => 'failed' as const);
    setRun((x) => (x ? { ...x, cancel: res === 'failed' ? 'failed' : 'requested' } : x));
  }, []);

  const saveQuery = useCallback(() => {
    setSaving({ name: '', id: savedId });
    useApp.getState().setActiveProfile(profileId);
    useApp.getState().setSidebarSection('queries');
  }, [savedId, profileId]);

  const beautify = useCallback((scope: 'selection' | 'all' = 'all') => {
    if (!profile || !editor.current) return;
    const text = editor.current.getText();
    const range = scope === 'selection' ? editor.current.getSelectionRange() : { from: 0, to: text.length };
    if (!range) return;
    const sql = text.slice(range.from, range.to);
    if (!sql.trim()) return;
    try {
      const formatted = formatSql(sql, profile.driver, beautifyUppercase);
      if (formatted !== sql) editor.current.replaceRange(range.from, range.to, formatted);
    } catch (e) {
      toast('error', { id: 'notification.formatSqlError', values: { detail: errorInfo(e).message } });
    }
  }, [profile, toast, beautifyUppercase]);

  const uglify = useCallback((scope: 'default' | 'selection' | 'all') => {
    if (!editor.current) return;
    const range = scope !== 'all' ? editor.current.getSelectionRange() : null;
    if (range) {
      const selected = editor.current.getText().slice(range.from, range.to);
      editor.current.replaceRange(range.from, range.to, uglifySql(selected));
    } else {
      editor.current.setText(uglifySql(editor.current.getText()));
    }
  }, []);

  const saveSqlFile = useCallback(async () => {
    const text = editor.current?.getText() ?? '';
    if (!text.trim()) {
      toast('error', 'Enter a SQL query first.');
      return;
    }
    try {
      const res = await api.query.saveFile(text, `${(profile?.name || 'query').replace(/\s+/g, '-')}.sql`);
      if (res.status === 'ok') toast('ok', `Saved to ${res.path}.`);
    } catch (e) {
      toast('error', errorInfo(e).message);
    }
  }, [profile, toast]);

  useEffect(() => {
    if (!active) return;
    return window.earthqlBridge.on('menu:command', (cmd) => {
      if (document.activeElement?.closest('.local-ai-chat') && cmd !== 'cancel') return;
      if (cmd === 'run') void execute(sqlRunDefault);
      if (cmd === 'run-all') void execute('all');
      if (cmd === 'cancel') void cancel();
      if (cmd === 'save') saveQuery();
      if (cmd === 'beautify' && !run && !document.querySelector('[aria-modal="true"]')) beautify();
      if (cmd === 'uglify') uglify('default');
      if (cmd === 'save-sql-file') void saveSqlFile();
    });
  }, [active, execute, cancel, saveQuery, beautify, uglify, saveSqlFile, sqlRunDefault, run]);

  useEffect(() => {
    if (!active || run) return;
    const onBeautifyShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]') ||
        (event.target instanceof Element && event.target.closest('.local-ai-chat')) ||
        !matchesAccelerator(event, effectiveAccelerator('beautify', sc.overrides))) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) beautify();
    };
    window.addEventListener('keydown', onBeautifyShortcut, true);
    return () => window.removeEventListener('keydown', onBeautifyShortcut, true);
  }, [active, beautify, run, sc.overrides]);

  const loadTableColumns = useCallback((object: ObjectPath) => {
    const key = JSON.stringify(object);
    const lookups = columnLookups.current;
    const existing = lookups.get(key);
    if (existing) return existing;
    const pending = api.meta.structure(profileId, object).then(({ columns }) => columns.map(({ name }) => name)).catch(() => []);
    if (lookups.size >= 100) {
      const first = lookups.keys().next().value;
      if (first !== undefined) lookups.delete(first);
    }
    lookups.set(key, pending);
    return pending;
  }, [profileId]);

  async function openTableFromEditor(object: ObjectPath) {
    try {
      const { kind } = await api.meta.structure(profileId, object);
      const state = useApp.getState();
      if (!state.connections[profileId] || !state.tabs.some((tab) => tab.id === tabId && tab.profileId === profileId)) return;
      state.openTab({ kind: 'table', profileId, object, objectKind: kind, initialView: 'data', preview: false }, true);
    } catch (error) {
      toast('error', errorInfo(error).message);
    }
  }

  async function loadMore(r: StatementResult) {
    if (!r.cursorId) return;
    setLoadingMore(true);
    try {
      const chunk = await api.query.more(r.cursorId, limit);
      setResults((rs) =>
        rs.map((x) =>
          x.index === r.index ? { ...x, rows: [...(x.rows ?? []), ...chunk.rows], hasMore: !chunk.done, cursorId: chunk.done ? undefined : x.cursorId } : x,
        ),
      );
    } catch (e) {
      const info = errorInfo(e);
      toast('error', info.message);
      setResults((rs) => rs.map((x) => (x.index === r.index ? { ...x, cursorId: undefined } : x)));
    } finally {
      setLoadingMore(false);
    }
  }

  if (!conn || !profile) return null;
  const current = results[activeResult];
  const elapsed = run ? now - run.started : 0;
  const fixWithAi = (error: ErrorInfo, index?: number) => {
    if (!runSnapshot || runSnapshot.profileId !== profileId) {
      toast('error', 'The original query is unavailable. Run it again before requesting a fix.');
      return;
    }
    const target = sqlRepairRange(runSnapshot.source, runSnapshot.offset, profile.driver, index);
    if (!target || runSnapshot.sql.slice(target.start, target.end) !== target.sql) {
      toast('error', 'Run the failed statement on its own before requesting a fix.');
      return;
    }
    setAiEdit({ id: uid(), prompt: sqlFixPrompt(error), sql: runSnapshot.sql,
      context: runSnapshot.context, repairRange: target });
  };

  async function copyError(error: ErrorInfo) {
    const text = [
      categoryTitle(error.category),
      error.message,
      error.code && `Code: ${error.code}`,
      error.hint && `Hint: ${error.hint}`,
    ].filter((line): line is string => !!line).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('ok', { id: 'notification.errorCopied' });
      return true;
    } catch (e) {
      toast('error', errorInfo(e).message);
      return false;
    }
  }

  return (
    <>
      <ContextBar profileId={profileId} target={<ContextPicker profileId={profileId} ctx={ctx} onChange={setCtx} />} kindLabel="SQL"
        connectionDisabled={!!run || loadingMore || !!exporting || !!saving}
        onConnectionChange={(nextId) => useApp.getState().moveSqlTab(tabId, nextId)} />
      <div className="sql-work-area">
        <div className="sql-split" ref={splitRef}>
          <div className="sql-editor-pane" style={{ flex: resultsCollapsed ? '1 1 0' : undefined, height: resultsCollapsed ? undefined : editorHeight ?? '40%' }}>
            <SqlEditor
              driver={profile.driver}
              initial={initialSql}
              onChange={(initialSql) => setSqlDraft(tabId, { initialSql })}
              schema={schema}
              context={{ ...ctx, schema: ctx.schema ?? (profile.driver === 'mysql' ? undefined : schema?.defaultNamespace) }}
              onOpenTable={(object) => void openTableFromEditor(object)}
              loadTableColumns={loadTableColumns}
              handleRef={editor}
              editorActions={{
                onBeautify: () => beautify(),
                onUglify: () => uglify('default'),
                onSave: saveQuery,
                onSplit: (side) => openSplit(tabId, side),
              }}
            />
          </div>
          <div className="toolbar" ref={toolbarRef}>
            {run ? (
              <button className="btn small danger" onClick={() => void cancel()} disabled={run.cancel === 'requesting'} title={sc.hint('Cancel', 'cancel')}>
                ■ Cancel
              </button>
            ) : (
              <SplitButton
                label={sqlRunDefault === 'all' ? '▶ Run All' : '▶ Run Current'}
                title={sqlRunDefault === 'all' ? sc.hint('Run the whole query', 'run-all') : sc.hint('Run the selection, or the statement under the cursor', 'run')}
                className="primary"
                menuLabel="Run options"
                menuClassName="run-options-menu"
                onClick={() => void execute(sqlRunDefault)}
              >
                {(close) => (
                  <>
                    <button type="button" role="menuitem" onClick={() => { void execute('all'); close(); }}><span><UiLabel>Run All</UiLabel></span><Kbd id="run-all" /></button>
                    <button type="button" role="menuitem" onClick={() => { void execute('current'); close(); }}><span><UiLabel>Run Current</UiLabel></span><Kbd id="run" /></button>
                    <div className="conn-menu-separator" role="separator" />
                    <button type="button" role="menuitem" onClick={() => { saveQuery(); close(); }}><span><UiLabel>Add to Queries</UiLabel></span><Kbd id="save" /></button>
                    <div className="conn-menu-separator" role="separator" />
                    <button type="button" role="menuitem" onClick={() => { void saveSqlFile(); close(); }}><span><UiLabel>Save SQL as…</UiLabel></span><Kbd id="save-sql-file" /></button>
                    <div className="conn-menu-separator" role="separator" />
                    <ContextSubmenu label="Default">
                      <button type="button" role="menuitemradio" aria-checked={sqlRunDefault === 'current'} className={`radio-item${sqlRunDefault === 'current' ? ' on' : ''}`} onClick={() => { setSqlRunDefault('current'); close(); }}>
                        <UiLabel>Run Current</UiLabel>
                      </button>
                      <button type="button" role="menuitemradio" aria-checked={sqlRunDefault === 'all'} className={`radio-item${sqlRunDefault === 'all' ? ' on' : ''}`} onClick={() => { setSqlRunDefault('all'); close(); }}>
                        <UiLabel>Run All</UiLabel>
                      </button>
                    </ContextSubmenu>
                  </>
                )}
              </SplitButton>
            )}
            <button ref={aiEditButton} className="btn small" type="button" aria-haspopup="dialog"
              aria-expanded={!!aiEdit} aria-controls={aiEdit ? aiEditId : undefined}
              onClick={() => setAiEdit((open) => open ? undefined : { id: uid() })}>
              <MaterialIcon name="askAi" />
              <UiLabel>Edit with AI</UiLabel>
            </button>
            <ToolbarDropdown
              trigger={limit === NO_LIMIT ? message('sql.rows.noLimit') : message('sql.rows.limit', { count: limit.toLocaleString() })}
              title={`Limit rows fetched (${profile.driver === 'mssql' ? 'TOP' : 'LIMIT'})`}
              disabled={!!run}
            >
              {(close) => (
                <>
                  <button type="button" role="menuitem" onClick={() => { setLimit(NO_LIMIT); close(); }}><UiLabel>No limit</UiLabel></button>
                  <div className="conn-menu-separator" role="separator" />
                  {LIMITS.map((n) => (
                    <button type="button" key={n} role="menuitem" onClick={() => { setLimit(n); close(); }}>
                      {message('sql.rows.limit', { count: n.toLocaleString() })}
                    </button>
                  ))}
                </>
              )}
            </ToolbarDropdown>
            <SplitButton label="Beautify" title={sc.hint('Format SQL', 'beautify')} menuLabel="Beautify options" menuClassName="beautify-menu" disabled={!!run} onClick={() => beautify()}>
              {(close) => (
                <>
                  <button type="button" role="menuitem" onClick={() => { beautify('selection'); close(); }}><UiLabel>Format Selection</UiLabel></button>
                  <button type="button" role="menuitem" aria-keyshortcuts={sc.aria('beautify')}
                    onClick={() => { beautify('all'); close(); }}><span><UiLabel>Format Entire Query</UiLabel></span><Kbd id="beautify" /></button>
                  <div className="conn-menu-separator" role="separator" />
                  <button type="button" role="menuitem" onClick={() => { uglify('selection'); close(); }}><UiLabel>Uglify Selection</UiLabel></button>
                  <button type="button" role="menuitem" onClick={() => { uglify('all'); close(); }}><span><UiLabel>Uglify Entire Query</UiLabel></span><Kbd id="uglify" /></button>
                </>
              )}
            </SplitButton>
            <span className="spacer" />
            {run && (
              <span className="row small">
                <Spinner />
                {run.statements > 1 && <span className="muted"><UiLabel>{`Statement ${run.statementIndex + 1} of ${run.statements}`}</UiLabel> ·</span>}
                <span><UiLabel>{run.cancel === 'requested' ? 'Cancel requested — waiting for the database to confirm…' : run.cancel === 'failed' ? 'Cancel request failed; still running…' : PHASE_TEXT[run.phase]}</UiLabel></span>
                <span className="muted">{formatDuration(elapsed)}</span>
              </span>
            )}
            {!run && response && <RunSummary response={response} results={results} />}
          </div>
          <div className="splitter" role="separator" aria-label={localizeUiText(language, 'Resize SQL results')} aria-orientation="horizontal"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId) || !splitRef.current || !resultFooter.current) return;
              const footerTop = resultFooter.current.getBoundingClientRect().top;
              if (event.clientY >= footerTop - 10) {
                setResultsCollapsed(true);
                return;
              }
              const available = footerTop - splitRef.current.getBoundingClientRect().top - (toolbarRef.current?.offsetHeight ?? 0);
              const desired = event.clientY - splitRef.current.getBoundingClientRect().top - (toolbarRef.current?.offsetHeight ?? 0);
              setEditorHeight(Math.max(90, Math.min(desired, available - 120)));
              setResultsCollapsed(false);
            }}
          />
          <div id={resultsId} className="results" hidden={resultsCollapsed}>
            {runError && (
              <div style={{ padding: 12 }}>
                <ErrorView error={runError} onDismiss={() => setRunError(null)}
                  actions={<>
                    <CopyErrorButton error={runError} onCopy={copyError} />
                    {runError.category !== 'cancelled' && runError.category !== 'outcome_unknown' &&
                      <button className="btn small" type="button" onClick={() => fixWithAi(runError)}>
                        <MaterialIcon name="askAi" /> <UiLabel>Fix with AI</UiLabel>
                      </button>}
                  </>} />
              </div>
            )}
            {!runError && results.length === 0 && !run && (
              <div className="state">
                <p>
                  {sc.label('run') ? (
                    <RichAppMessage id={sqlRunDefault === 'all' ? 'sqlTab.emptyResultWithShortcut.all' : 'sqlTab.emptyResultWithShortcut.current'}
                      values={{ shortcut: <Keys keys={sc.label('run')} /> }} />
                  ) : <AppMessage id={sqlRunDefault === 'all' ? 'sqlTab.emptyResultWithoutShortcut.all' : 'sqlTab.emptyResultWithoutShortcut.current'} />}
                </p>
                {schema?.truncated && <p className="muted small"><AppMessage id="sqlTab.autocompleteShowsOnlyPartOfThisDatabaseVery" /></p>}
              </div>
            )}
            {run && results.length === 0 && (
              <div className="state">
                <Spinner />
                <p><UiLabel>{PHASE_TEXT[run.phase]}</UiLabel></p>
              </div>
            )}
            {results.length > 1 && (
              <div className="result-tabs">
                {results.map((r, i) => (
                  <button key={i} className={i === activeResult ? 'on' : ''} onClick={() => setActiveResult(i)} title={r.sql}>
                    <StatusDot status={r.status} />
                    {i + 1}. {r.command || <UiLabel>Statement</UiLabel>}
                    {r.columns ? ` (${(r.rows?.length ?? 0).toLocaleString()}${r.hasMore ? '+' : ''})` : ''}
                  </button>
                ))}
              </div>
            )}
            {current && (
              <>
              {lastRunMode === 'explain' && current.status === 'ok' && current.rows && <div style={{ overflow: 'auto', maxHeight: '50%', padding: 12 }}>
                <b><UiLabel>Estimated query plan</UiLabel></b>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{current.rows.map((row) => row.map((cell) => formatPlanCell(cellToText(cell, 'NULL'))).join('\t')).join('\n')}</pre>
              </div>}
              <ResultView
                key={`${response?.runId}-${current.index}`}
                result={current}
                cancelOutcome={response?.cancel}
                onExport={() => setExporting(current)}
                onRefresh={() => void execute(lastRunMode)}
                onFix={(error) => fixWithAi(error, current.index)}
                onCopyError={(error) => copyError(error)}
              />
              </>
            )}
          </div>
          <div ref={resultFooter} className="statusbar sql-result-footer">
            <ResultFooter result={current} loadingMore={loadingMore} onLoadMore={() => { if (current) void loadMore(current); }}
              onExport={() => { if (current?.columns) setExporting(current); }} />
            <button type="button" className="btn small ghost icon" aria-controls={resultsId} aria-expanded={!resultsCollapsed}
              aria-label={localizeUiText(language, resultsCollapsed ? 'Show Result' : 'Hide Result')} title={localizeUiText(language, resultsCollapsed ? 'Show Result' : 'Hide Result')}
              onClick={() => setResultsCollapsed((collapsed) => !collapsed)}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
                <path d="M2 9.5h12" />
              </svg>
            </button>
          </div>
        </div>
        {active && selectedTabId === tabId && sidebarProfileId === profileId && sidebarSection !== 'items' && document.getElementById('sidebar-query-library') && createPortal(
          <QueryLibrary
            profileId={profileId}
            mode={sidebarSection === 'history' ? 'history' : 'saved'}
            version={historyVersion + refreshVersion}
            saving={saving}
            onSavingChange={setSaving}
            getText={() => editor.current?.getText() ?? ''}
            ctx={ctx}
            onOpen={(q, ctxOverride) => {
              editor.current?.setText(q);
              if (ctxOverride) setCtx(ctxOverride);
              editor.current?.focus();
            }}
            onSaved={(q) => setSavedId(q.id)}
          />,
          document.getElementById('sidebar-query-library')!,
        )}
      </div>
      {exporting && (
        <ExportDialog name={profile.name.replace(/\s+/g, '-') + '-query'} options={exportOptions(exporting, profileId, ctx, profile.driver)}
          onClose={() => setExporting(null)}
          onExported={(id) => {
            // Exporting the entire result reads the open cursor to the end; it cannot load more afterwards.
            if (id === 'cursor') setResults((rs) => rs.map((x) => (x.index === exporting.index ? { ...x, cursorId: undefined } : x)));
          }}
        />
      )}
      {aiEdit && active && (
        <LocalAiSqlEdit key={aiEdit.id} id={aiEditId} anchor={aiEditButton} profileId={profileId} driver={profile.driver} context={ctx} schema={schema}
          initialPrompt={aiEdit.prompt} expectedSql={aiEdit.sql} expectedContext={aiEdit.context} repairRange={aiEdit.repairRange}
          getSql={() => editor.current?.getText() ?? ''}
          applySql={(original, sql, proposalContext) => {
            const current = editor.current;
            const tab = useApp.getState().tabs.find((item) => item.id === tabId);
            if (!current || !tab || tab.kind !== 'sql' || tab.profileId !== profileId ||
              !canApplyAiSql(original, current.getText(), proposalContext,
                JSON.stringify([profile.driver, tab.context.catalog, tab.context.database, tab.context.schema]))) return false;
            current.replaceAllIsolated(sql);
            current.focus();
            return true;
          }}
          onClose={() => setAiEdit(undefined)} />
      )}
    </>
  );
}

function exportOptions(r: StatementResult, profileId: string, ctx: ExecContext, driver: Parameters<typeof isReadOnlyStatement>[1]): ExportOption[] {
  const cols = r.columns ?? [];
  const rows = r.rows ?? [];
  if (!r.hasMore) {
    return [{ id: 'all', label: `All rows (${rows.length.toLocaleString()}) — the complete result is loaded`, scope: { kind: 'loaded', columns: cols, rows } }];
  }
  const opts: ExportOption[] = [{ id: 'loaded', label: `Loaded rows only (${rows.length.toLocaleString()})`, scope: { kind: 'loaded', columns: cols, rows } }];
  if (r.cursorId) {
    opts.push({
      id: 'cursor',
      label: 'Entire result',
      detail: 'Writes the loaded rows, then keeps reading the still-open result to the end. The statement is not run again.',
      scope: { kind: 'cursor', cursorId: r.cursorId, columns: cols, rows },
    });
  } else if (isReadOnlyStatement(r.sql, driver)) {
    opts.push({
      id: 'rerun',
      label: 'Entire result (runs the statement again)',
      detail: 'The open result was closed, so the read-only statement is executed again and every row is streamed to the file. Data may have changed since.',
      scope: { kind: 'rerun', profileId, sql: r.sql, context: ctx },
    });
  } else {
    opts.push({
      id: 'none',
      label: 'Entire result',
      unavailable: 'the open result was closed and this statement may change data, so EarthQL will not run it again.',
    });
  }
  return opts;
}

function StatusDot({ status }: { status: StatementResult['status'] }) {
  const color = status === 'ok' ? 'var(--ok)' : status === 'cancelled' ? 'var(--accent)' : status === 'skipped' ? 'var(--text-3)' : status === 'outcome_unknown' ? 'var(--warn)' : 'var(--danger)';
  return <span className="dot" style={{ background: color }} />;
}

function RunSummary({ response, results }: { response: RunResponse; results: StatementResult[] }) {
  const total = results.reduce((a, r) => a + r.durationMs, 0);
  const errors = results.filter((r) => r.status === 'error').length;
  const unknown = results.some((r) => r.status === 'outcome_unknown');
  return (
    <span className="row small">
      {response.cancel === 'confirmed' && <span className="pill info"><UiLabel>Cancelled — confirmed by the database</UiLabel></span>}
      {response.cancel === 'completed-before-cancel' && <span className="pill"><UiLabel>Finished before the cancel took effect</UiLabel></span>}
      {unknown && <span className="pill warn"><UiLabel>Write result unknown</UiLabel></span>}
      {errors > 0 && <span className="pill danger"><UiLabel>{plural(errors, 'error')}</UiLabel></span>}
      {response.cancel === 'none' && errors === 0 && !unknown && <span className="pill ok"><UiLabel>Success</UiLabel></span>}
      <span className="muted">{formatDuration(total)}</span>
    </span>
  );
}

function ResultView({
  result,
  cancelOutcome,
  onExport,
  onRefresh,
  onFix,
  onCopyError,
}: {
  result: StatementResult;
  cancelOutcome?: RunResponse['cancel'];
  onExport: () => void;
  onRefresh: () => void;
  onFix: (error: ErrorInfo) => void;
  onCopyError: (error: ErrorInfo) => Promise<boolean>;
}) {
  if (result.status === 'skipped')
    return (
      <div className="state">
        <p>Not run — an earlier statement failed or the run was cancelled.</p>
        <pre className="sql" style={{ maxWidth: 640 }}>{result.sql}</pre>
      </div>
    );
  if (result.error) {
    const error = result.error;
    return (
      <div style={{ padding: 12 }} className="col scroll">
        <ErrorView error={error} actions={<>
          <CopyErrorButton error={error} onCopy={onCopyError} />
          {result.status === 'error' &&
            <button type="button" className="btn small" onClick={() => onFix(error)}>
              <MaterialIcon name="askAi" /> <UiLabel>Fix with AI</UiLabel>
            </button>}
        </>} />
        {result.status === 'cancelled' && cancelOutcome === 'confirmed' && <div className="muted small">The database confirmed the cancellation. You can run the next query now.</div>}
        <pre className="sql">{result.sql}</pre>
      </div>
    );
  }
  if (!result.columns) {
    return (
      <div className="state">
        <div className="big-ico">✓</div>
        <h3>{result.command || 'Statement'} completed</h3>
        <p>
          {result.rowsAffected !== undefined ? plural(result.rowsAffected, 'row') + ' affected' : 'No rows returned'} · {formatDuration(result.durationMs)}
        </p>
        {result.notices?.map((n, i) => (
          <p key={i} className="muted small">
            {n}
          </p>
        ))}
      </div>
    );
  }
  return <DataGrid columns={result.columns} rows={result.rows ?? []} enableCellSuggestions emptyText="The query returned no rows." onRefresh={onRefresh} onExportPage={onExport} />;
}

function ResultFooter({ result, onLoadMore, loadingMore, onExport }: {
  result?: StatementResult;
  onLoadMore(): void;
  loadingMore: boolean;
  onExport(): void;
}) {
  type CopyFormat = Exclude<(typeof GRID_COPY_FORMATS)[number]['format'], 'insert'>;
  const [copyFormat, setCopyFormat] = useState<CopyFormat>('plain');
  const { copied, showCopied } = useCopyFeedback();
  const toast = useApp((s) => s.toast);
  const rowCount = result?.rows?.length ?? 0;
  const message = useAppMessage();
  async function copyResult() {
    if (!result?.columns) return false;
    const columns = result.columns;
    const rows = result.rows ?? [];
    try {
      switch (copyFormat) {
        case 'plain':
          await navigator.clipboard.writeText(toTsv(columns, rows));
          break;
        case 'json':
          await navigator.clipboard.writeText(toJsonRows(columns, rows));
          break;
        case 'html':
          await writeClipboardHtml(toHtmlTable(columns, rows), toTsv(columns, rows));
          break;
        case 'markdown':
          await navigator.clipboard.writeText(toMarkdownTable(columns, rows));
          break;
        case 'csv':
          await navigator.clipboard.writeText(csvRows(rows));
          break;
        case 'csv-header':
          await navigator.clipboard.writeText(toCsv(columns, rows));
          break;
      }
      toast('ok', { id: 'notification.resultCopied' });
      showCopied();
      return true;
    } catch (error) {
      toast('error', errorInfo(error).message);
      return false;
    }
  }
  return <>
    <div className="sql-result-info">
      {result?.columns ? <>
        <span>{message(rowCount === 1 ? 'sql.row.loaded' : 'sql.rows.loaded', { count: rowCount })}</span>
        {result.hasMore ? (
          <span className="pill warn" title="The app stopped loading at the row limit; more rows exist.">
            <UiLabel>More available</UiLabel>
          </span>
        ) : (
          <span className="pill"><UiLabel>Complete result</UiLabel></span>
        )}
        {result.hasMore &&
          (result.cursorId ? (
            <button className="btn small" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? <Spinner /> : null} <UiLabel>{`Load ${result.limit?.toLocaleString()} more`}</UiLabel>
            </button>
          ) : (
            <span className="muted"><UiLabel>Run this statement on its own to load more.</UiLabel></span>
          ))}
        {result.notices && result.notices.length > 0 && (
          <span className="muted" title={result.notices.join('\n')} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            ⓘ {result.notices[0]}
          </span>
        )}
      </> : <span className="muted"><UiLabel>{
        !result ? 'Result' : result.status !== 'ok' ? 'Query result' :
          result.rowsAffected === undefined ? 'No rows returned' : `${plural(result.rowsAffected, 'row')} affected`
      }</UiLabel></span>}
    </div>
    <SplitButton
      label={<CopyFeedback label="Copy Result" copied={copied} />}
      disabled={!result?.columns}
      menuLabel="Copy result as"
      menuClassName="result-copy-menu"
      onClick={() => void copyResult()}
    >
      {(close) => GRID_COPY_FORMATS.filter(({ format }) => format !== 'insert').map(({ format, label }) => (
        <button key={format} type="button" role="menuitemradio" aria-checked={format === copyFormat}
          className={`radio-item${format === copyFormat ? ' on' : ''}`}
          onClick={() => {
            if (format !== 'insert') setCopyFormat(format);
            close();
          }}>
          <UiLabel>{label}</UiLabel>
        </button>
      ))}
    </SplitButton>
    <button type="button" className="btn small" disabled={!result?.columns} onClick={onExport}><UiLabel>Export CSV…</UiLabel></button>
  </>;
}

function CopyErrorButton({ error, onCopy }: { error: ErrorInfo; onCopy: (error: ErrorInfo) => Promise<boolean> }) {
  const { copied, showCopied } = useCopyFeedback();
  async function copy() {
    if (await onCopy(error)) showCopied();
  }
  return <button type="button" className="btn small" onClick={() => void copy()}>
    <CopyFeedback label="Copy Error" copied={copied} />
  </button>;
}

function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function showCopied() {
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }
  return { copied, showCopied };
}

function CopyFeedback({ label, copied }: { label: string; copied: boolean }) {
  return <>
    {copied ? (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="m3 8 3.5 3.5L13 4.5" />
      </svg>
    ) : <MaterialIcon name="copy" />}
    <span className="copy-feedback-label">
      <span className={copied ? 'copy-feedback-reserved' : undefined}><UiLabel>{label}</UiLabel></span>
      {copied && <span><UiLabel>Copied</UiLabel></span>}
    </span>
  </>;
}

function ContextPicker({ profileId, ctx, onChange }: { profileId: string; ctx: ExecContext; onChange: (c: ExecContext) => void }) {
  const conn = useApp((s) => s.connections[profileId]);
  const hierarchy = conn?.capabilities.hierarchy ?? [];
  const topKind = hierarchy[0] as 'catalog' | 'database';
  const hasSchema = hierarchy.includes('schema');
  const top = topKind === 'catalog' ? ctx.catalog : ctx.database;
  const [tops, setTops] = useState<string[]>([]);
  const [schemas, setSchemas] = useState<string[]>([]);

  useEffect(() => {
    api.meta.children(profileId, null).then((n) => setTops(n.map((x) => x.name))).catch(() => setTops([]));
  }, [profileId]);

  useEffect(() => {
    if (!hasSchema || !top) return setSchemas([]);
    const node: TreeNode = { kind: topKind, name: top, path: {}, hasChildren: true };
    api.meta.children(profileId, node).then((n) => setSchemas(n.map((x) => x.name))).catch(() => setSchemas([]));
  }, [profileId, top, topKind, hasSchema]);

  const setTop = (v: string) => onChange(topKind === 'catalog' ? { catalog: v || undefined, schema: undefined } : { ...ctx, database: v || undefined, schema: undefined });

  return (
    <span className="row" style={{ gap: 4 }}>
      <select className="select" style={{ height: 22, maxWidth: 200 }} value={top ?? ''} onChange={(e) => setTop(e.target.value)} title={topKind === 'catalog' ? 'Catalog' : 'Database'}>
        <option value=""><UiLabel>{topKind === 'catalog' ? '(session catalog)' : '(default database)'}</UiLabel></option>
        {[...new Set([top, ...tops].filter((x): x is string => !!x))].map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
      {hasSchema && (
        <>
          <span className="sep">.</span>
          <select className="select" style={{ height: 22, maxWidth: 200 }} value={ctx.schema ?? ''} onChange={(e) => onChange({ ...ctx, schema: e.target.value || undefined })} title="Schema">
            <option value=""><UiLabel>(default schema)</UiLabel></option>
            {[...new Set([ctx.schema, ...schemas].filter((x): x is string => !!x))].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </>
      )}
    </span>
  );
}
