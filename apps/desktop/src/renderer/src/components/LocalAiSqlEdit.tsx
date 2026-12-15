import { UiLabel, AppMessage } from './LocalizedText';
import { askGroundedSql, groundLocalAi } from '../local-ai-grounding';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { CompletionSchema, DriverId, ExecContext } from '@earthql/core';
import { AI_INPUT_LIMIT, DEFAULT_LOCAL_AI_MODEL } from '../../../shared/local-ai';
import { api, errorInfo, uid } from '../api';
import { enqueueLocalAiTask } from '../local-ai-queue';
import { sqlDiff } from '../local-ai-sql-diff';
import { useApp } from '../store';
import { LocalAiModelMenu, LocalAiModelStatus, useLocalAiModel } from './LocalAi';
import { LocalAiPromptInput, type LocalAiPromptHandle } from './LocalAiPromptInput';
import { useLocalAiTables } from './useLocalAiTables';

type Proposal = { original: string; sql: string; context: string };

export function LocalAiSqlEdit({ id, anchor, profileId, driver, context, schema, getSql, applySql, onClose, initialPrompt = '', expectedSql, expectedContext, repairRange }: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  profileId: string;
  driver: DriverId;
  context: ExecContext;
  schema: CompletionSchema | null;
  getSql: () => string;
  applySql: (original: string, sql: string, context: string) => boolean;
  onClose: () => void;
  initialPrompt?: string;
  expectedSql?: string;
  expectedContext?: string;
  repairRange?: { start: number; end: number };
}) {
  const { status, canSelect, selecting, selectModel, selectionError } = useLocalAiModel();
  const [prompt, setPrompt] = useState(initialPrompt);
  const [proposal, setProposal] = useState<Proposal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const currentJob = useRef<{ id: string; cancelled: boolean; started: boolean } | null>(null);
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const promptInput = useRef<LocalAiPromptHandle>(null);
  const { tables, searchingTables, searchTables } = useLocalAiTables(profileId, driver, context, schema);
  const contextKey = JSON.stringify([driver, context.catalog, context.database, context.schema]);
  const diff = useMemo(() => proposal ? sqlDiff(proposal.original, proposal.sql) : [], [proposal]);
  const available = status?.phase === 'ready' || status?.phase === 'loading' || status?.phase === 'answering';

  useLayoutEffect(() => {
    const button = anchor.current;
    if (!button) return;
    const update = () => {
      const rect = button.getBoundingClientRect();
      const margin = 8;
      const width = Math.min(440, window.innerWidth - 2 * margin);
      const above = rect.top - margin;
      const below = window.innerHeight - rect.bottom - margin;
      const placeAbove = above >= below;
      setPosition({
        width,
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)),
        maxHeight: Math.max(0, (placeAbove ? above : below) - 6),
        ...(placeAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(button);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
      anchor.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchor, onClose]);

  useEffect(() => () => {
    const job = currentJob.current;
    if (!job) return;
    job.cancelled = true;
    if (job.started) void api.localAi.cancel(job.id).catch((error) => useApp.getState().toast('error', errorInfo(error).message));
  }, []);

  function generate() {
    if (!status || !available || selecting || busy || !prompt.trim()) return;
    const original = getSql();
    if ((expectedSql !== undefined && original !== expectedSql) ||
      (expectedContext !== undefined && contextKey !== expectedContext)) {
      setError('The SQL or database context changed since the error. Run the query again before requesting a fix.');
      return;
    }
    const editedSql = repairRange ? original.slice(repairRange.start, repairRange.end) : original;
    if (editedSql.length > AI_INPUT_LIMIT) {
      setError('SQL exceeds 3,500 characters. Shorten it before generating.');
      return;
    }
    const job = { id: uid(), cancelled: false, started: false };
    currentJob.current = job;
    setError('');
    setProposal(undefined);
    setBusy(true);
    const requestPrompt = prompt.trim();
    const modelId = status.modelId;
    void enqueueLocalAiTask(async () => {
      if (job.cancelled) return;
      try {
        const grounding = await groundLocalAi({ prompt: requestPrompt, existingSql: editedSql, tables, schema, context, driver,
          loadStructure: (object) => api.meta.structure(profileId, object, !!repairRange) });
        if (job.cancelled) return;
        const request = { mode: 'edit' as const, driver, prompt: grounding.prompt, sql: editedSql, schema: grounding.schema, repair: !!repairRange };
        const sql = await askGroundedSql(request, grounding, async (next) => {
          if (job.cancelled) return null;
          job.started = true;
          return api.localAi.ask(job.id, modelId, next);
        });
        if (job.cancelled) return;
        if (sql === null) throw new Error('The request was cancelled.');
        const replacement = repairRange
          ? original.slice(0, repairRange.start) + sql.replace(/;$/, '') + original.slice(repairRange.end)
          : sql;
        setProposal({ original, sql: replacement, context: contextKey });
      } catch (error) {
        if (!job.cancelled) setError(errorInfo(error).message);
      } finally {
        if (!job.cancelled) {
          currentJob.current = null;
          setBusy(false);
        }
      }
    });
  }

  function apply() {
    if (!proposal) return;
    if (proposal.context !== contextKey || !applySql(proposal.original, proposal.sql, proposal.context)) {
      setError('The SQL or database context changed. Generate a new proposal before applying.');
      return;
    }
    onClose();
  }

  return createPortal(
    <section id={id} role="dialog" aria-label="Edit with AI" className="ai-sql-edit-popover" style={position}>
      <div className="row ai-sql-edit-heading">
        <span className="spacer" />
        <button type="button" className="btn ghost icon" aria-label="Close" onClick={() => { onClose(); anchor.current?.focus(); }}>✕</button>
      </div>
      <form className="col ai-sql-edit-content" onSubmit={(event) => { event.preventDefault(); generate(); }}>
        <LocalAiPromptInput ref={promptInput} value={prompt} label="Instructions" autoFocus
          tables={tables} incomplete={!!schema?.truncated} loading={searchingTables}
          onSearch={() => { void searchTables().catch((error) => setError(errorInfo(error).message)); }} onChange={setPrompt} />
        <LocalAiModelStatus key={status?.modelId} status={status} showSize selecting={selecting} />
        {(error || selectionError) && <div role="alert" className="errbox"><UiLabel>{error || selectionError}</UiLabel></div>}
        <div className="row local-ai-chat-submit">
          <button type="button" className="btn small ghost icon local-ai-add-table" aria-label="Add a table" title="Add a table"
            disabled={prompt.length >= AI_INPUT_LIMIT} onMouseDown={(event) => event.preventDefault()}
            onClick={() => promptInput.current?.openTableList()}>@</button>
          <span className="spacer" />
          <LocalAiModelMenu modelId={status?.modelId ?? DEFAULT_LOCAL_AI_MODEL} disabled={!canSelect || busy}
            onSelect={(modelId) => void selectModel(modelId)} />
          <button type="submit" className="btn primary" disabled={!available || selecting || busy || !prompt.trim()}>
            {busy ? 'Generating…' : 'Generate proposal'}
          </button>
        </div>
        {proposal && <>
          <strong>Review changes</strong>
          {proposal.original === proposal.sql ? <p className="muted"><UiLabel>No changes suggested.</UiLabel></p> :
            <pre className="ai-sql-diff" aria-label="SQL changes">{diff.map((line, index) =>
              <span key={index} className={'ai-sql-diff-' + line.kind}><span aria-hidden="true">{line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}</span>{line.text}</span>)}</pre>}
          {proposal.original !== proposal.sql && <p className="muted small"><AppMessage id="localAiSqlEdit.applyingReplacesTheSqlInThisTabYou" /></p>}
        </>}
        {proposal && proposal.original !== proposal.sql && <div className="row">
          <span className="spacer" />
          <button type="button" className="btn primary" disabled={busy} onClick={apply}><UiLabel>Apply to editor</UiLabel></button>
        </div>}
      </form>
    </section>,
    document.body,
  );
}
