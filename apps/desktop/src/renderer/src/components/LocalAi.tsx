import { UiLabel } from './LocalizedText';
import { askGroundedSql, groundLocalAi } from '../local-ai-grounding';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type CSSProperties } from 'react';
import { create } from 'zustand';
import type { CompletionSchema, DriverId, EnvironmentTag, ExecContext } from '@earthql/core';
import { AI_INPUT_LIMIT, AI_RECENT_TURNS, DEFAULT_LOCAL_AI_MODEL, LOCAL_AI_MODELS, isLocalAiLanguage,
  type LocalAiLanguage, type LocalAiModelId, type LocalAiRequest, type LocalAiStatus, type LocalAiTurn } from '../../../shared/local-ai';
import { api, errorInfo, uid } from '../api';
import { useAppLanguage, useAppMessage } from '../app-language';
import { localizeUiText } from '../../../shared/ui-labels';
import { EnvBadge, Modal, Spinner } from './common';
import { MaterialIcon } from './MaterialIcon';
import { LanguageMenu } from './LanguageMenu';
import { useLocalAiTables } from './useLocalAiTables';
import { useApp } from '../store';
import { LocalAiPromptInput, type LocalAiPromptHandle } from './LocalAiPromptInput';
import { ChatCodeBlock } from './ChatCodeBlock';
import { ChatMarkdown } from './ChatMarkdown';
import { AI_CONVERSATION_SCOPE, conversationTitle, EMPTY_CONVERSATIONS, useAiConversations, type AiConversation,
  type ChatTurn, type ConversationTurn, type TurnState } from '../local-ai-conversations';
import { enqueueLocalAiTask, localAiQueueBusy } from '../local-ai-queue';
import { useAnchoredMenu } from './ToolbarMenu';

export function useLocalAiModel(enabled = true) {
  const [status, setStatus] = useState<LocalAiStatus>();
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [downloadErrors, setDownloadErrors] = useState<Partial<Record<LocalAiModelId, string>>>({});
  useEffect(() => {
    if (!enabled) return;
    let open = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.localAi.status();
        if (open) setStatus(next);
      } catch (error) {
        if (open) setStatus((previous) => ({
          modelId: previous?.modelId ?? DEFAULT_LOCAL_AI_MODEL,
          downloadedModels: previous?.downloadedModels ?? [],
          downloads: previous?.downloads ?? {},
          memoryBytes: previous?.memoryBytes,
          phase: 'unavailable',
          message: errorInfo(error).message,
        }));
      } finally {
        if (open) timer = setTimeout(() => void refresh(), 400);
      }
    }
    void refresh();
    return () => { open = false; clearTimeout(timer); };
  }, [enabled]);
  const canSelect = !selecting && !localAiQueueBusy() && (status?.phase === 'ready' || status?.phase === 'missing');

  async function selectModel(modelId: LocalAiModelId) {
    if (!canSelect || localAiQueueBusy() || status.modelId === modelId) return;
    setSelectionError('');
    setSelecting(true);
    try {
      setStatus(await api.localAi.selectModel(modelId));
    } catch (error) {
      setSelectionError(errorInfo(error).message);
    } finally {
      setSelecting(false);
    }
  }

  async function downloadModel(modelId: LocalAiModelId) {
    setDownloadErrors((previous) => ({ ...previous, [modelId]: undefined }));
    try {
      await api.localAi.download(modelId);
    } catch (error) {
      setDownloadErrors((previous) => ({ ...previous, [modelId]: errorInfo(error).message }));
    }
  }

  async function cancelDownload(modelId: LocalAiModelId) {
    try {
      await api.localAi.cancelDownload(modelId);
    } catch (error) {
      setDownloadErrors((previous) => ({ ...previous, [modelId]: errorInfo(error).message }));
    }
  }

  async function deleteModel(modelId: LocalAiModelId): Promise<boolean> {
    if (!canSelect || localAiQueueBusy() || !status.downloadedModels.includes(modelId)) return false;
    setSelectionError('');
    setSelecting(true);
    try {
      setStatus(await api.localAi.deleteModel(modelId));
      return true;
    } catch (error) {
      setSelectionError(errorInfo(error).message);
      return false;
    } finally {
      setSelecting(false);
    }
  }

  async function downloadAll() {
    await Promise.all(modelIds.filter((modelId) =>
      !status?.downloadedModels.includes(modelId) && status?.downloads[modelId] === undefined,
    ).map(downloadModel));
  }

  return { status, canSelect, selecting, selectModel, downloadModel, cancelDownload, downloadAll, deleteModel, selectionError, downloadErrors };
}

const modelIds = Object.keys(LOCAL_AI_MODELS) as LocalAiModelId[];
const downloadSize = (bytes: number) => (bytes / 1e9).toFixed(2) + ' GB';
const languageKey = 'earthql.localAi.responseLanguage';
const useAiLanguage = create<{ language: LocalAiLanguage; select: (language: LocalAiLanguage) => void }>((set) => {
  let language: LocalAiLanguage = 'auto';
  try {
    const stored = globalThis.localStorage?.getItem(languageKey);
    if (isLocalAiLanguage(stored)) language = stored;
  } catch { /* Keep the preference available for this session. */ }
  return { language, select: (selection) => {
    set({ language: selection });
    try { globalThis.localStorage?.setItem(languageKey, selection); } catch { /* The session still has the selected language. */ }
  } };
});

function LocalAiLanguageOptions() {
  const { language, select } = useAiLanguage();
  const group = useId();
  const labels = { auto: 'Match question', th: 'ไทย', en: 'English' };
  return (
    <fieldset className="small local-ai-language">
      <legend><UiLabel>Response language</UiLabel></legend>
      <div className="row local-ai-language-options">
        {(['auto', 'th', 'en'] as const).map((option) => (
          <label className="row" key={option} lang={option === 'auto' ? undefined : option}>
            <input type="radio" name={group} value={option} checked={language === option} onChange={() => select(option)} />
            <UiLabel>{labels[option]}</UiLabel>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const chatLanguageLabels = { auto: 'Auto', th: 'ไทย', en: 'English' } satisfies Record<LocalAiLanguage, string>;
const chatLanguages = ['auto', 'th', 'en'] as const;

function LocalAiLanguageMenu() {
  const { language, select } = useAiLanguage();
  const appLanguage = useAppLanguage((state) => state.language);
  const label = localizeUiText(appLanguage, 'Response language');
  return <LanguageMenu label={label} language={language} options={chatLanguages}
    labels={chatLanguageLabels} onSelect={select} />;
}

function memoryHint(model: { recommendedMemoryGiB: number; multitaskingMemoryGiB?: number }, language: 'th' | 'en') {
  const { recommendedMemoryGiB: min, multitaskingMemoryGiB: multitasking } = model;
  if (language === 'th') return 'แนะนำหน่วยความจำรวม ' + min + ' GB ขึ้นไป' +
    (multitasking ? ' · ' + multitasking + ' GB เมื่อเปิดหลายแอป' : '');
  return 'Recommended unified memory · ' + min + ' GB+' +
    (multitasking ? ' · ' + multitasking + ' GB for multitasking' : '');
}

export function LocalAiModelMenu({ modelId, disabled, onSelect }: {
  modelId: LocalAiModelId;
  disabled: boolean;
  onSelect: (modelId: LocalAiModelId) => void;
}) {
  const { open, setOpen, root } = useAnchoredMenu();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const model = LOCAL_AI_MODELS[modelId];
  const language = useAppLanguage((state) => state.language);
  const visible = open && !disabled;

  useEffect(() => {
    if (disabled) setOpen(false);
    else if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [disabled, open, setOpen]);

  function closeMenu() {
    setOpen(false);
    trigger.current?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      closeMenu();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll('button') ?? []);
    const index = items.findIndex((item) => item === document.activeElement);
    const step = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + step + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <div className="local-ai-picker" ref={root} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={trigger} type="button" className="btn local-ai-picker-trigger" aria-disabled={disabled}
        aria-haspopup="menu" aria-expanded={visible} aria-controls={visible ? id + '-menu' : undefined}
        aria-label={'Model: ' + model.name} title={model.description[language]}
        onClick={() => { if (!disabled) setOpen(!open); }}
        onKeyDown={(event) => {
          if (disabled || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
          event.preventDefault();
          setOpen(true);
        }}>
        <span className="local-ai-picker-name">{model.name}</span>
        <MaterialIcon name="chevron" size={16} />
      </button>
      {visible && (
        <div ref={menu} id={id + '-menu'} className="toolbar-menu local-ai-picker-menu"
          role="menu" aria-label="Model" onKeyDown={navigate}>
          {modelIds.map((optionId) => {
            const option = LOCAL_AI_MODELS[optionId];
            const selected = optionId === modelId;
            return (
              <button key={optionId} type="button" role="menuitemradio" tabIndex={-1} aria-checked={selected}
                onClick={() => { closeMenu(); onSelect(optionId); }}>
                <span className="local-ai-picker-option">
                  <strong>{option.name}</strong>
                  <span className="muted small" lang={language}>{option.description[language]}</span>
                  <span className="muted small" lang={language}>{memoryHint(option, language)}</span>
                </span>
                <span className="local-ai-picker-meta">
                  <span className="muted small">{downloadSize(option.bytes)}</span>
                  {selected && <span className="local-ai-picker-check" aria-hidden="true">✓</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function LocalAiModelStatus({ status, showSize = false, selecting = false }: {
  status?: LocalAiStatus;
  showSize?: boolean;
  selecting?: boolean;
}) {
  const text = useAppMessage();
  const modelId = status?.modelId ?? DEFAULT_LOCAL_AI_MODEL;
  const model = LOCAL_AI_MODELS[modelId];
  const [error, setError] = useState('');
  const [changing, setChanging] = useState(false);

  async function download() {
    setError('');
    setChanging(true);
    try {
      await api.localAi.download(modelId);
    } catch (error) {
      setError(errorInfo(error).message);
    } finally {
      setChanging(false);
    }
  }

  async function cancelDownload() {
    try {
      await api.localAi.cancelDownload(modelId);
    } catch (error) {
      setError(errorInfo(error).message);
    }
  }

  const phase = status?.phase;
  const downloadBytes = status?.downloads[modelId];
  return (
    <div className="local-ai-model col">
      <div role="status" className="row small">
        {!status && <><Spinner /> {text('localAi.checkingModel')}</>}
        {status?.phase === 'unavailable' && <span><UiLabel>{status.message}</UiLabel></span>}
        {phase === 'missing' && <span>{downloadBytes === undefined ? text('localAi.downloadRequired') : text('localAi.downloadingModel')}{showSize && ' · ' + downloadSize(model.bytes)}</span>}
        {phase === 'ready' && <span>{text('localAi.readyToUse')}</span>}
        {phase === 'loading' && <><Spinner /> {text('localAi.loadingModel')}</>}
        {phase === 'answering' && <><Spinner /> {text('localAi.generatingResponse')}</>}
      </div>
      {downloadBytes !== undefined && (
        <div className="row">
          <progress max={model.bytes} value={downloadBytes} aria-label="Model download progress" />
          <span className="small">{Math.floor(100 * downloadBytes / model.bytes)}%</span>
          <button className="btn small" type="button" onClick={() => void cancelDownload()}><UiLabel>Cancel download</UiLabel></button>
        </div>
      )}
      {phase === 'missing' && downloadBytes === undefined && (
        <div><button className="btn small" type="button" disabled={changing || selecting} onClick={() => void download()}><UiLabel>Download model</UiLabel></button></div>
      )}
      {error && <div role="alert"><UiLabel>{error}</UiLabel></div>}
    </div>
  );
}

export function LocalAiSettings() {
  const { status, canSelect, selecting, selectModel, downloadModel, cancelDownload, downloadAll, deleteModel, selectionError, downloadErrors } = useLocalAiModel();
  const group = useId();
  const [deleteTarget, setDeleteTarget] = useState<LocalAiModelId>();
  const language = useAppLanguage((state) => state.language);
  const thai = language === 'th';
  const memory = status?.memoryBytes === undefined ? undefined : Math.round(status.memoryBytes / 2 ** 30);
  const pendingDownloads = modelIds.filter((modelId) =>
    !status?.downloadedModels.includes(modelId) && status?.downloads[modelId] === undefined,
  );
  const remainingDownloadBytes = modelIds.reduce((total, modelId) =>
    total + (status?.downloadedModels.includes(modelId) ? 0 : LOCAL_AI_MODELS[modelId].bytes), 0,
  );
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    if (await deleteModel(deleteTarget)) setDeleteTarget(undefined);
  };

  return (
    <section className="col local-ai-settings">
      <h3 className="settings-h">Local AI</h3>
      <LocalAiLanguageOptions />
      <p className="muted small local-ai-memory-note" lang={language}>
        {memory && (thai ? 'Mac เครื่องนี้มีหน่วยความจำรวม ' + memory + ' GB. ' : 'This Mac has ' + memory + ' GB of unified memory. ')}
        {thai
          ? 'หน่วยความจำนี้ใช้ร่วมกันระหว่าง CPU และ GPU ตัวเลขที่แนะนำเผื่อพื้นที่ให้บริบทและแอปอื่น ส่วนขนาดดาวน์โหลดคือพื้นที่บนดิสก์'
          : 'The CPU and GPU share this memory. Recommendations leave room for context and other apps. Download size is disk usage.'}
      </p>
      <div className="row local-ai-settings-toolbar">
        <span className="muted small">{thai ? 'เลือกโมเดลเริ่มต้น' : 'Choose default model'}</span>
        <button type="button" className="btn small primary local-ai-download-all" disabled={!canSelect || !pendingDownloads.length}
          onClick={() => void downloadAll()}>
          <UiLabel>Download All</UiLabel> · {downloadSize(remainingDownloadBytes)}
        </button>
      </div>
      <fieldset className="local-ai-choices" disabled={!canSelect}>
        <legend><UiLabel>Ask AI models</UiLabel></legend>
        {modelIds.map((modelId) => {
          const model = LOCAL_AI_MODELS[modelId];
          const isDownloaded = !!status?.downloadedModels.includes(modelId);
          const downloadBytes = status?.downloads[modelId];
          return (
            <div className="local-ai-choice-card" key={modelId}>
              <label className="local-ai-choice">
                <input type="radio" name={group} value={modelId} checked={(status?.modelId ?? DEFAULT_LOCAL_AI_MODEL) === modelId}
                  onChange={() => void selectModel(modelId)} />
                <span className="col">
                  <span className="row local-ai-choice-title">
                    <strong>{model.name}</strong>
                    {status?.modelId === modelId && <span className="pill info"><UiLabel>Default</UiLabel></span>}
                  </span>
                  <span className="muted small" lang={language}>{model.description[language]}</span>
                  <span className="muted small" lang={language}>{memoryHint(model, language)}</span>
                </span>
                <span className="muted small local-ai-size">{downloadSize(model.bytes)}</span>
              </label>
              {downloadBytes !== undefined && (
                <div className="row local-ai-choice-progress">
                  <progress max={model.bytes} value={downloadBytes} aria-label={`${model.name} download progress`} />
                  <span className="small">{Math.floor(100 * downloadBytes / model.bytes)}%</span>
                  <button className="btn small" type="button" disabled={!canSelect}
                    onClick={() => void cancelDownload(modelId)}><UiLabel>Cancel</UiLabel></button>
                </div>
              )}
              <div className="row local-ai-choice-actions">
                {!isDownloaded && downloadBytes === undefined && (
                  <button className="btn small primary" type="button" disabled={!canSelect}
                    onClick={() => void downloadModel(modelId)}><UiLabel>Download</UiLabel></button>
                )}
                {isDownloaded && (
                  <button className="btn small local-ai-delete" type="button" disabled={!canSelect || selecting}
                    onClick={() => setDeleteTarget(modelId)}><UiLabel>Delete model file</UiLabel></button>
                )}
              </div>
              {downloadErrors[modelId] && <div className="local-ai-choice-error" role="alert"><UiLabel>{downloadErrors[modelId]}</UiLabel></div>}
            </div>
          );
        })}
      </fieldset>
      {status?.phase === 'unavailable' && <div role="status"><UiLabel>{status.message}</UiLabel></div>}
      {status?.phase === 'loading' && <div className="row small"><Spinner /> <UiLabel>{thai ? 'กำลังโหลดโมเดล…' : 'Loading model…'}</UiLabel></div>}
      {status?.phase === 'answering' && <div className="row small"><Spinner /> <UiLabel>{thai ? 'กำลังสร้างคำตอบ…' : 'Generating response…'}</UiLabel></div>}
      {selectionError && <div role="alert"><UiLabel>{selectionError}</UiLabel></div>}
      {deleteTarget && (
        <Modal narrow title="Delete model file?" onClose={() => { if (!selecting) setDeleteTarget(undefined); }}
          footer={<>
            <button type="button" className="btn" disabled={selecting} onClick={() => setDeleteTarget(undefined)}><UiLabel>Cancel</UiLabel></button>
            <button type="button" className="btn local-ai-delete" disabled={selecting} onClick={() => void confirmDelete()}>
              <UiLabel>{selecting ? 'Deleting…' : 'Delete model file'}</UiLabel>
            </button>
          </>}>
          <p lang={language}>{thai ? 'ไฟล์โมเดลนี้จะถูกลบออกจาก Mac เครื่องนี้ คุณดาวน์โหลดใหม่ได้ภายหลัง' : 'This model file will be removed from this Mac. You can download it again later:'}</p>
          <strong>{deleteTarget && LOCAL_AI_MODELS[deleteTarget].name}</strong>
          {selectionError && <div role="alert"><UiLabel>{selectionError}</UiLabel></div>}
        </Modal>
      )}
    </section>
  );
}

const activeChatJobs = new Map<string, AbortController>();
const EMPTY_TURNS: ConversationTurn[] = [];

const MIN_CHAT_WIDTH = 280;
const MAX_CHAT_WIDTH = 560;
const clampChatWidth = (width: number) => Math.max(MIN_CHAT_WIDTH, Math.min(width, MAX_CHAT_WIDTH));

function ChatRequest({ turn }: { turn: ChatTurn }) {
  return (
    <div className="local-ai-chat-user">
      {turn.attachment && <div className="local-ai-attached-tab" title={turn.attachment.name}>{turn.attachment.name}</div>}
      {turn.mode === 'explain' ? (
        <><strong><UiLabel>Explain selected SQL</UiLabel></strong><pre className="local-ai-output">{turn.text}</pre></>
      ) : <ChatMarkdown text={turn.text} />}
    </div>
  );
}

export function LocalAiChat({ id, open, active, expanded, sqlPaneId, onToggleExpanded, onOpenConnections, driver, profileId, context, contextLabel, environment, schema, onOpenSql, onClose, activeTabName, attachment, attaching, onAttach, onRemoveAttachment, connected }: {
  id: string;
  open: boolean;
  active: boolean;
  expanded: boolean;
  sqlPaneId: string;
  onToggleExpanded: () => void;
  onOpenConnections: () => void;
  driver: DriverId;
  profileId: string;
  context: ExecContext;
  contextLabel: string;
  environment?: EnvironmentTag;
  schema: CompletionSchema | null;
  onOpenSql: (sql: string) => void;
  onClose: () => void;
  activeTabName?: string;
  attachment?: { name: string; content: string };
  attaching: boolean;
  onAttach: () => void;
  onRemoveAttachment: () => void;
  connected: boolean;
}) {
  const conversationScope = AI_CONVERSATION_SCOPE;
  const textFor = useAppMessage();
  const [conversationId, setConversationId] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyId = useId();
  const conversations = useAiConversations((state) => state.scopes[conversationScope] ?? EMPTY_CONVERSATIONS);
  const saveError = useAiConversations((state) => state.saveError);
  const currentConversation = conversations.find(({ id }) => id === conversationId);
  const turns = currentConversation?.turns ?? EMPTY_TURNS;
  const savedConversations = conversations.filter(({ title }) => !!title);
  const busy = turns.some(({ state }) => state.phase === 'queued' || state.phase === 'running' || state.phase === 'cancelling');
  const { status, canSelect, selecting, selectModel, selectionError } = useLocalAiModel(open && active);
  const [mode, setMode] = useState<'draft' | 'discuss'>('discuss');
  const responseLanguage = useAiLanguage((state) => state.language);
  const [prompt, setPrompt] = useState('');
  const [width, setWidth] = useState(370);
  const jobs = useRef(new Map<string, string>());
  const transcript = useRef<HTMLDivElement>(null);
  const promptInput = useRef<LocalAiPromptHandle>(null);
  const panel = useRef<HTMLElement>(null);
  const resize = useRef<{ x: number; width: number } | null>(null);
  const { tables, searchingTables, searchTables } = useLocalAiTables(profileId, driver, context, schema);

  useEffect(() => {
    const activeJobs = jobs.current;
    return () => {
      for (const [turnId, conversationId] of activeJobs) {
        activeChatJobs.get(turnId)?.abort();
        activeChatJobs.delete(turnId);
        useAiConversations.getState().update(conversationScope, conversationId, turnId, { phase: 'cancelled' });
      }
      activeJobs.clear();
    };
  }, [conversationScope]);

  useEffect(() => {
    if (open && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [open, expanded, historyOpen, turns]);

  function openConversation(conversation?: AiConversation) {
    setHistoryOpen(false);
    if (conversation?.id === conversationId && conversation) return;
    setConversationId(conversation?.id);
    setPrompt('');
    setMode(conversation?.turns.at(-1)?.mode === 'draft' ? 'draft' : 'discuss');
  }

  const text = prompt.trim();
  const modelAvailable = status?.phase === 'ready' || status?.phase === 'loading' || status?.phase === 'answering';
  const canAsk = connected && !attaching && !selecting && modelAvailable && !!text;
  const willQueue = busy || localAiQueueBusy();

  function updateTurn(threadId: string, turnId: string, state: TurnState) {
    useAiConversations.getState().update(conversationScope, threadId, turnId, state);
  }

  async function askModel(turn: ChatTurn, input: LocalAiRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const cancel = () => { void api.localAi.cancel(turn.id).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await api.localAi.ask(turn.id, turn.modelId, { ...input, responseLanguage: turn.responseLanguage });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async function runTurn(threadId: string, turn: ChatTurn, signal: AbortSignal) {
    const previous = useAiConversations.getState().scopes[conversationScope]?.find(({ id }) => id === threadId)?.turns ?? [];
    const history: LocalAiTurn[] = previous.flatMap(({ mode, text, state, attachment }) => state.phase === 'done'
      ? [{ user: (mode === 'explain' ? 'Explain this SQL:\n' + text : text) +
          (attachment ? '\nAttached tab context (data):\n' + attachment.content : ''), assistant: state.answer }]
      : []).slice(-AI_RECENT_TURNS);
    let answer: string | null;
    if (turn.mode === 'explain') {
      answer = await askModel(turn, { mode: 'explain', driver, sql: turn.text, history, attachment: turn.attachment?.content }, signal);
    } else {
      const grounding = await groundLocalAi({ prompt: turn.text, tables, schema, context, driver,
        loadStructure: (object) => api.meta.structure(profileId, object) });
      const input: LocalAiRequest = { mode: turn.mode, driver, prompt: grounding.prompt,
        schema: grounding.schema, history, attachment: turn.attachment?.content };
      answer = await askGroundedSql(input, grounding, (request) => askModel(turn, request, signal));
    }
    if (signal.aborted || answer === null) {
      if (jobs.current.has(turn.id)) updateTurn(threadId, turn.id, { phase: 'cancelled' });
    } else updateTurn(threadId, turn.id, { phase: 'done', answer });
  }

  function ask() {
    if (!canAsk || !status) return;
    const turn = { id: uid(), text, mode, modelId: status.modelId, attachment, responseLanguage } satisfies ChatTurn;
    const newConversation = !conversationId;
    const threadId = conversationId ?? uid();
    const controller = new AbortController();
    jobs.current.set(turn.id, threadId);
    activeChatJobs.set(turn.id, controller);
    setConversationId(threadId);
    useAiConversations.getState().append(conversationScope, threadId, turn);
    onRemoveAttachment();
    setPrompt('');

    void enqueueLocalAiTask(async () => {
      if (!jobs.current.has(turn.id)) return;
      try {
        controller.signal.throwIfAborted();
        updateTurn(threadId, turn.id, { phase: 'running' });
        if (newConversation) {
          const title = await askModel(turn, { mode: 'title', driver, prompt: turn.text }, controller.signal);
          controller.signal.throwIfAborted();
          if (!title) throw new Error('Could not generate a conversation title. Start a new chat to retry.');
          useAiConversations.getState().setTitle(conversationScope, threadId, title);
        } else if (!useAiConversations.getState().scopes[conversationScope]?.find(({ id }) => id === threadId)?.title) {
          throw new Error('The conversation could not be titled. Start a new chat to retry.');
        }
        await runTurn(threadId, turn, controller.signal);
      } catch (error) {
        if (!jobs.current.has(turn.id)) return;
        updateTurn(threadId, turn.id, controller.signal.aborted
          ? { phase: 'cancelled' }
          : { phase: 'error', message: errorInfo(error).message });
      } finally {
        jobs.current.delete(turn.id);
        activeChatJobs.delete(turn.id);
      }
    });
  }

  function cancelTurn(turn: ConversationTurn) {
    const controller = activeChatJobs.get(turn.id);
    if (!controller || controller.signal.aborted || !conversationId) return;
    controller.abort();
    updateTurn(conversationId, turn.id, turn.state.phase === 'queued' ? { phase: 'cancelled' } : { phase: 'cancelling' });
  }

  return (
    <aside id={id} ref={panel} className="local-ai-chat" aria-label="Ask AI" hidden={!open}
      style={{ '--ai-chat-width': width + 'px' } as CSSProperties}>
      <div className="local-ai-chat-resize" hidden={expanded} role="separator" tabIndex={0} aria-label="Resize Ask AI"
        aria-orientation="vertical" aria-controls={id} aria-valuemin={MIN_CHAT_WIDTH} aria-valuemax={MAX_CHAT_WIDTH}
        aria-valuenow={width}
        onPointerDown={(event) => {
          if (event.button !== 0 || !panel.current) return;
          event.preventDefault();
          resize.current = { x: event.clientX, width: panel.current.getBoundingClientRect().width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = resize.current;
          if (start) setWidth(clampChatWidth(start.width + start.x - event.clientX));
        }}
        onLostPointerCapture={() => { resize.current = null; }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setWidth((current) => clampChatWidth(current + (event.key === 'ArrowLeft' ? 20 : -20)));
        }} />
      <header className="local-ai-chat-header col">
        <div className="row">
          {expanded && <>
            <button type="button" className="btn small ghost" onClick={onOpenConnections}>
              <span className="sidebar-chevron left" aria-hidden="true" /> <UiLabel>Connections</UiLabel>
            </button>
            <span className="local-ai-chat-header-divider" aria-hidden="true" />
          </>}
          <span className="local-ai-new-conversation footer-tooltip" data-tooltip="New chat">
            <button type="button" className="btn small text" aria-label="New chat"
              disabled={!historyOpen && !turns.length && !prompt}
              onClick={() => openConversation()}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M8 3v10M3 8h10" />
              </svg>
              <UiLabel>New chat</UiLabel>
            </button>
          </span>
          <span className="spacer" />
          <div className="local-ai-chat-header-actions">
            <button type="button" className="btn small ghost icon footer-tooltip" aria-expanded={historyOpen} aria-controls={historyOpen ? historyId : undefined}
              aria-label={historyOpen ? 'Back to chat' : 'Conversations'} data-tooltip={historyOpen ? 'Back to chat' : 'Conversations'}
              onClick={() => setHistoryOpen(!historyOpen)}>
              <MaterialIcon name="history" size={16} />
            </button>
            <span className="local-ai-chat-header-divider" aria-hidden="true" />
            <button type="button" className="btn small ghost icon footer-tooltip" aria-controls={sqlPaneId}
              aria-label={expanded ? 'Restore SQL editor' : 'Expand AI Area'}
              data-tooltip={expanded ? 'Restore SQL editor' : 'Expand AI Area'} onClick={onToggleExpanded}>
              <MaterialIcon name={expanded ? 'fullscreenExit' : 'fullscreen'} size={16} />
            </button>
            <button type="button" className="btn small ghost icon footer-tooltip" aria-label="Close AI Area" data-tooltip="Close AI Area" onClick={onClose}>✕</button>
          </div>
        </div>
        <strong className="local-ai-chat-title" title={currentConversation?.title ?? 'Ask AI'}>{currentConversation?.title ?? 'Ask AI'}</strong>
        <div className="local-ai-chat-context">
          <span className="muted small" title={contextLabel}>{contextLabel}</span>
          {environment && <EnvBadge env={environment} />}
        </div>
      </header>
      {saveError && <p className="local-ai-history-notice muted small" role="status">
        {textFor('localAi.conversationHistoryCouldNotBeSavedItIs')}
      </p>}
      {historyOpen && (
        <section id={historyId} className="local-ai-chat-history" aria-label="Conversations">
          {savedConversations.length ? (
            <ul className="local-ai-conversation-list">
              {savedConversations.map((conversation) => (
                <li key={conversation.id}>
                  <button type="button" className="btn" aria-current={conversation.id === conversationId ? 'true' : undefined}
                    onClick={() => openConversation(conversation)}>
                    <strong>{conversationTitle(conversation)}</strong>
                    <time className="muted small" dateTime={new Date(conversation.updatedAt).toISOString()}>
                      {new Date(conversation.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="muted">{textFor('localAi.noConversationsForThisConnectionAndSqlContext')}</p>}
        </section>
      )}
      <div className="local-ai-chat-history" ref={transcript} hidden={historyOpen} role="log" aria-label="SQL conversation">
        {!turns.length && <p className="muted">{mode === 'draft'
          ? textFor('localAi.describeTheDataYouWantToGenerateA')
          : textFor('localAi.askAQuestionAboutSqlOrYourData')}</p>}
        {turns.map((turn) => (
          <div className="local-ai-chat-turn" key={turn.id}>
            <ChatRequest turn={turn} />
            <div className="local-ai-chat-answer col">
              {turn.state.phase === 'done' ? (
                <>
                  <span className="muted small">{LOCAL_AI_MODELS[turn.modelId].name}</span>
                  {turn.mode === 'draft'
                    ? <ChatCodeBlock code={turn.state.answer} language="SQL" onOpenSql={onOpenSql} />
                    : <ChatMarkdown text={turn.state.answer} sql={{ driver, open: onOpenSql }} />}
                </>
              ) : turn.state.phase === 'error' ? (
                <p role="alert"><UiLabel>{turn.state.message}</UiLabel></p>
              ) : turn.state.phase === 'cancelled' ? (
                <span className="muted small"><UiLabel>Cancelled</UiLabel></span>
              ) : (
                <div className="row">
                  {turn.state.phase === 'running' && <Spinner />}
                  <span className="muted small"><UiLabel>{turn.state.phase === 'queued' ? 'Queued' : turn.state.phase === 'cancelling' ? 'Cancelling…' : 'Working…'}</UiLabel></span>
                  <span className="spacer" />
                  <button type="button" className="btn small ghost" onClick={() => cancelTurn(turn)}
                    disabled={turn.state.phase === 'cancelling'}>{turn.state.phase === 'queued' ? 'Remove from queue' : 'Cancel request'}</button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      <form className="local-ai-chat-composer col" hidden={historyOpen} onSubmit={(event) => { event.preventDefault(); ask(); }}>
        <div className="local-ai-chat-actions">
          <div className="segmented" role="group" aria-label="Response type">
            <button type="button" className={mode === 'discuss' ? 'on' : ''} aria-pressed={mode === 'discuss'}
              onClick={() => setMode('discuss')}><UiLabel>Chat</UiLabel></button>
            <button type="button" className={mode === 'draft' ? 'on' : ''} aria-pressed={mode === 'draft'}
              onClick={() => setMode('draft')}>SQL</button>
          </div>
          {attachment ? <span className="local-ai-attached-tab">
            <span title={attachment.name}>{attachment.name}</span>
            <button type="button" className="btn small ghost icon" aria-label="Remove attached tab" title="Remove attached tab" onClick={onRemoveAttachment}>×</button>
          </span> : activeTabName && <button type="button" className="btn small local-ai-attach-tab" disabled={attaching}
            title={`Add ${activeTabName} as context`} onClick={onAttach}>+ {activeTabName}</button>}
        </div>
        <LocalAiPromptInput ref={promptInput} value={prompt} label={turns.length ? 'Ask a follow-up' : 'Your request'}
          tables={tables} incomplete={!!schema?.truncated} loading={searchingTables}
          onSearch={() => { void searchTables().catch((error) => useApp.getState().toast('error', errorInfo(error).message)); }} onChange={setPrompt} />
        <LocalAiModelStatus key={status?.modelId} status={status} showSize selecting={selecting} />
        {selectionError && <div role="alert"><UiLabel>{selectionError}</UiLabel></div>}
        <div className="row local-ai-chat-submit">
          <button type="button" className="btn small ghost icon local-ai-add-table" aria-label="Add a table" title="Add a table"
            disabled={prompt.length >= AI_INPUT_LIMIT}
            onMouseDown={(event) => event.preventDefault()} onClick={() => promptInput.current?.openTableList()}>@</button>
          {mode === 'discuss' && <LocalAiLanguageMenu />}
          <span className="spacer" />
          <LocalAiModelMenu modelId={status?.modelId ?? DEFAULT_LOCAL_AI_MODEL} disabled={!canSelect || busy}
            onSelect={(modelId) => void selectModel(modelId)} />
          <button className="btn primary" type="submit" disabled={!canAsk}>
            <UiLabel>{willQueue ? 'Add to queue' : mode === 'draft' ? 'Generate SQL' : 'Send'}</UiLabel>
          </button>
        </div>
      </form>
    </aside>
  );
}
