import { AppMessage, UiLabel } from './LocalizedText';
import { formatAppNotice, localizeUiText } from '../../../shared/ui-labels';
import { useAppLanguage, useAppMessage } from '../app-language';
import { MaterialIcon } from './MaterialIcon';
import { redo as redoCodeMirror, undo as undoCodeMirror } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { createPortal, flushSync } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompletionSchema, DriverId, ExecContext } from '@earthql/core';
import { version as appVersion } from '../../../../package.json';
import { api, errorInfo, onMenuCommand } from '../api';
import { connectionName, profileOf, tabsForConnection, useApp, type Tab } from '../store';
import { tabContext } from '../local-ai-tab-context';
import { ConnectionsScreen } from './ConnectionsScreen';
import { CreateTableTab } from './CreateTableTab';
import { Sidebar } from './Sidebar';
import { SqlTab } from './SqlTab';
import { TableTab } from './TableTab';
import { TabBar, tabTitle } from './TabBar';
import { LocalAiChat } from './LocalAi';
import { PanelDropPreview } from './PanelDropPreview';
import { ErrorBoundary } from './ErrorBoundary';
import { KeychainUpdateDialog } from './KeychainUpdateDialog';
import { FeedbackDialog } from './FeedbackDialog';
import { SettingsDialog } from './SettingsDialog';
import { NotificationsButton } from './NotificationsButton';
import { AppLanguageMenu } from './LanguageMenu';
import { ReleaseNotesDialog } from './ReleaseNotesDialog';
import { UpdateButton } from './UpdateButton';
import { WorkspacesMenu } from './WorkspacesMenu';
import { DriverIcon, Modal, Spinner } from './common';
import { Keys, useShortcuts } from './Shortcut';
import { useAnchoredMenu } from './ToolbarMenu';
import { effectiveAccelerator, matchesAccelerator } from '../../../shared/keybindings';

const releaseNotesSeenKey = `earthql.releaseNotesSeen.${appVersion}`;

function DevCorner() {
  const [hidden, setHidden] = useState(false);
  const corner = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hidden) return;
    const handleMouseMove = (event: MouseEvent) => {
      const bounds = corner.current?.getBoundingClientRect();
      if (bounds && (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom)) {
        setHidden(false);
      }
    };
    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [hidden]);

  return <div ref={corner} className={`dev-corner${hidden ? ' is-hidden' : ''}`} aria-label="Developer Mode">
    <span onMouseEnter={() => setHidden(true)}>DEV</span>
  </div>;
}

function FooterActions({ onSettings, onKeychain, onFeedback, onReleaseNotes }: {
  onSettings: () => void;
  onKeychain: () => void;
  onFeedback: () => void;
  onReleaseNotes: (trigger: HTMLButtonElement) => void;
}) {
  const appMenuLabel = useAppMessage()("app.applicationMenu");
  const { open, setOpen, root } = useAnchoredMenu();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const sc = useShortcuts();

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus();
  }, [open]);

  function choose(action: () => void) {
    flushSync(() => setOpen(false));
    trigger.current?.focus();
    action();
  }

  return <div className="footer-actions no-drag" ref={root}>
    <button type="button" className="btn small ghost footer-tooltip" aria-label={appMenuLabel}
      data-tooltip={appMenuLabel} aria-haspopup="menu" aria-expanded={open} ref={trigger}
      onClick={() => setOpen((shown) => !shown)}>
      <MaterialIcon name="menu" />
    </button>
    {open && <div className="toolbar-menu footer-actions-menu" role="menu" aria-label={appMenuLabel} ref={menu}
      onBlur={(event) => { if (!root.current?.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          trigger.current?.focus();
          setOpen(false);
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = items.findIndex((item) => item === document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      <button type="button" role="menuitem" aria-keyshortcuts={sc.aria('open-settings')} onClick={() => choose(onSettings)}>
        <MaterialIcon name="settings" />
        <span><UiLabel>Settings</UiLabel></span>
      </button>
      <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => choose(onKeychain)}>
        <MaterialIcon name="key" className="keychain-glyph" />
        <span><UiLabel>Keychain</UiLabel></span>
      </button>
      <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => choose(onFeedback)}>
        <MaterialIcon name="feedback" />
        <span><UiLabel>Feedback &amp; Bug report</UiLabel></span>
      </button>
      <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => choose(() => {
        if (trigger.current) onReleaseNotes(trigger.current);
      })}>
        <MaterialIcon name="file" />
        <span><UiLabel>Release notes</UiLabel></span>
        <small className="muted">v{appVersion}</small>
      </button>
      <button type="button" role="menuitem" onClick={() => choose(() => {
        void api.updates.check().then((supported) => {
          if (!supported) useApp.getState().toast('info', 'Update checks are unavailable in this build.');
        }).catch((error) => useApp.getState().toast('error', errorInfo(error).message));
      })}>
        <MaterialIcon name="refresh" />
        <span><UiLabel>Check for updates</UiLabel></span>
      </button>
    </div>}
  </div>;
}

function renderTabContent(t: Tab, active: boolean) {
  return (
    <ErrorBoundary label="this tab">
      <div style={{ display: 'contents' }}
        onPointerDownCapture={(event) => {
          if (!(event.target instanceof Element && event.target.closest('.grid-wrap'))) useApp.getState().keepTab(t.id);
        }}
        onKeyDownCapture={(event) => {
          if (!(event.target instanceof Element && event.target.closest('.grid-wrap'))) useApp.getState().keepTab(t.id);
        }}
        onChangeCapture={() => useApp.getState().keepTab(t.id)}>
      {t.kind === 'table' && (
        <TableTab tabId={t.id} profileId={t.profileId} object={t.object} objectKind={t.objectKind} initialView={t.initialView} initialFilters={t.initialFilters} browse={t.browse} active={active} refreshVersion={t.refreshVersion} />
      )}
      {t.kind === 'sql' && <SqlTab key={t.profileId} tabId={t.id} profileId={t.profileId} initialSql={t.initialSql} rowLimit={t.rowLimit} context={t.context} active={active} refreshVersion={t.refreshVersion} />}
      {t.kind === 'create' && <CreateTableTab tabId={t.id} profileId={t.profileId} container={t.container} draft={t.draft} refreshVersion={t.refreshVersion} />}
      </div>
    </ErrorBoundary>
  );
}

/** Reparent the host, keeping the editor/grid React tree mounted when a tab moves panels. */
function MountedTab({ tab, host, visible, active }: { tab: Tab; host: HTMLDivElement | null; visible: boolean; active: boolean }) {
  const [element] = useState(() => {
    const element = document.createElement('div');
    element.className = 'tab-pane';
    return element;
  });
  useLayoutEffect(() => {
    host?.appendChild(element);
    return () => { element.remove(); };
  }, [host, element]);
  const [visited, setVisited] = useState(visible);
  useLayoutEffect(() => {
    element.hidden = !visible;
    if (visible) setVisited(true);
  }, [element, visible]);
  useLayoutEffect(() => {
    const activate = () => {
      if (visible && useApp.getState().activeTabId !== tab.id) useApp.getState().activateTab(tab.id);
    };
    element.addEventListener('pointerdown', activate, true);
    element.addEventListener('focusin', activate, true);
    return () => {
      element.removeEventListener('pointerdown', activate, true);
      element.removeEventListener('focusin', activate, true);
    };
  }, [element, tab.id, visible]);
  return (visible || visited) ? createPortal(renderTabContent(tab, active), element) : null;
}

type AiTabAttachment = { name: string; content: string; profileId: string; driver: DriverId; context: ExecContext };

function WorkspaceAiSidebar({ tab, profileId, open, active, expanded, onToggleExpanded }: {
  tab?: Tab;
  profileId?: string;
  open: boolean;
  active: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const [attachment, setAttachment] = useState<AiTabAttachment>();
  const [attaching, setAttaching] = useState(false);
  const [schemaResult, setSchemaResult] = useState<{ key: string; value: CompletionSchema }>();
  const connectionId = attachment?.profileId ?? tab?.profileId ?? profileId;
  const connection = useApp((s) => connectionId ? s.connections[connectionId] : undefined);
  const profile = connectionId ? profileOf(connectionId)?.profile : undefined;
  const driver = attachment?.driver ?? profile?.driver ?? 'postgres';
  const source = attachment?.context ?? (tab?.kind === 'sql' ? tab.context : tab?.kind === 'table' ? tab.object : tab?.container) ?? connection?.defaultContext;
  const context = useMemo(() => ({ catalog: source?.catalog, database: source?.database, schema: source?.schema }),
    [source?.catalog, source?.database, source?.schema]);
  const connected = !!connectionId && connection?.status === 'connected' && !!profile;
  const schemaKey = JSON.stringify([connectionId, context]);
  const schema = schemaResult?.key === schemaKey ? schemaResult.value : null;
  useEffect(() => {
    let alive = true;
    if (connected && connectionId) {
      void api.meta.completion(connectionId, context).then((value) => { if (alive) setSchemaResult({ key: schemaKey, value }); }).catch((error) => {
        if (alive) useApp.getState().toast('error', `Could not load AI schema: ${errorInfo(error).message}`);
      });
    }
    return () => { alive = false; };
  }, [connected, connectionId, context, schemaKey]);

  async function attachTab() {
    if (!tab || attaching) return;
    const tabProfile = profileOf(tab.profileId)?.profile;
    if (!tabProfile) {
      useApp.getState().toast('error', 'The tab connection is unavailable.');
      return;
    }
    setAttaching(true);
    try {
      const structure = tab.kind === 'table' ? await api.meta.structure(tab.profileId, tab.object) : undefined;
      const sourceContext = tab.kind === 'sql' ? tab.context : tab.kind === 'table' ? tab.object : tab.container;
      setAttachment({ name: tabTitle(tab), content: tabContext(tab, structure), profileId: tab.profileId, driver: tabProfile.driver,
        context: { catalog: sourceContext.catalog, database: sourceContext.database, schema: sourceContext.schema } });
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    } finally { setAttaching(false); }
  }

  const location = [context.catalog, context.database, context.schema ?? schema?.defaultNamespace].filter(Boolean).join('.');
  return <LocalAiChat id="workspace-ai-sidebar" open={open} active={active} expanded={expanded}
    sqlPaneId="workspace-main" onToggleExpanded={onToggleExpanded} onOpenConnections={() => useApp.getState().setScreen('connections')}
    driver={driver} profileId={connectionId ?? ''}
    context={context} contextLabel={profile ? [profile.name, location].filter(Boolean).join(' / ') : 'Open a connection to use Ask AI'} environment={profile?.env}
    schema={schema} connected={connected} activeTabName={tab ? tabTitle(tab) : undefined}
    attachment={attachment} attaching={attaching} onAttach={() => void attachTab()} onRemoveAttachment={() => setAttachment(undefined)}
    onOpenSql={(sql) => {
      if (!connectionId || !connected) return useApp.getState().toast('error', 'Open a connection to create a SQL tab.');
      useApp.getState().newSqlTab(connectionId, sql, context);
    }} onClose={() => useApp.getState().setAiSidebarOpen(false)} />;
}

export function App() {
  const language = useAppLanguage((state) => state.language);
  useEffect(() => { void api.applyAppLanguage?.(language).catch(() => {}); }, [language]);
  const [keychainOpen, setKeychainOpen] = useState(false);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(() => {
    try { return localStorage.getItem(releaseNotesSeenKey) !== 'true'; }
    catch { return true; }
  });
  const releaseNotesTrigger = useRef<HTMLButtonElement | null>(null);

  function openReleaseNotes(trigger: HTMLButtonElement) {
    releaseNotesTrigger.current = trigger;
    setReleaseNotesOpen(true);
  }

  function dismissReleaseNotes() {
    setReleaseNotesOpen(false);
    releaseNotesTrigger.current?.focus();
    releaseNotesTrigger.current = null;
    try { localStorage.setItem(releaseNotesSeenKey, 'true'); }
    catch { /* The dialog can still be dismissed in this session. */ }
  }

  const sc = useShortcuts();
  useEffect(() => {
    const clearDrag = () => useApp.getState().setDraggedTabId(null);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  // The menu is built with default shortcuts at launch; push the saved overrides once the UI is up.
  useEffect(() => {
    void api.keybindings.apply(useApp.getState().keybindings).catch(() => undefined);
  }, []);
  const { screen, tabs, activeTabId, activeProfileId, newSqlTab, setScreen, loadProfiles, toasts } = useApp();
  const { startWorkspace, workspaceBusy, workspaceRevision, connections, connectionTabGroups, workspaceUnavailable } = useApp();
  const { connecting, stopConnecting, discardPrompt, resolveDiscard } = useApp();
  const openingConnections = Object.keys(connecting).filter((id) => connecting[id] && !connections[id]);
  const { splitPane, closeSplit, focusedPane, focusPane, draggedTabId } = useApp();
  const [mainHost, setMainHost] = useState<HTMLDivElement | null>(null);
  const [splitHost, setSplitHost] = useState<HTMLDivElement | null>(null);
  const profiles = useApp((s) => s.profiles);
  const editProfileId = useApp((s) => s.editProfileId);
  const [newRequested, setNewRequested] = useState(0);
  const [feedback, setFeedback] = useState<{ screenshot: string | null } | null>(null);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [splitWidth, setSplitWidth] = useState<number | null>(null);
  const [splitHeight, setSplitHeight] = useState<number | null>(null);
  const connectionTabs = tabsForConnection({ tabs, activeProfileId, connectionTabGroups, workspaceUnavailable });
  const activeTab = connectionTabs.find((tab) => tab.id === activeTabId);
  const aiProfileId = activeTab?.profileId ?? activeProfileId ??
    Object.keys(connections).find((id) => connections[id].status === 'connected');
  const aiSidebarOpen = useApp((s) => s.aiSidebarOpen);
  const [aiExpanded, setAiExpanded] = useState(false);

  const formatFooterShortcut = (command: string, id: string) => {
    const shortcut = sc.label(id);
    return shortcut ? `${shortcut} : ${localizeUiText(language, command)}` : '';
  };
  const footerHint = screen === 'connections' ? formatFooterShortcut('New connection', 'new-connection')
    : activeTab?.kind === 'sql' ? formatFooterShortcut('Run current statement', 'run')
    : activeTab?.kind === 'table' ? activeTab.initialView === 'structure'
      ? formatFooterShortcut('Refresh structure', 'refresh') : `⌘F : ${localizeUiText(language, 'Filter rows')}`
    : '';
  const hasWorkspace = useApp((state) => Object.keys(state.connections).length > 0);
  const footerHints = [
    footerHint,
    screen === 'workspace' ? formatFooterShortcut('Open SQL Query', 'new-sql-tab') : '',
    screen === 'workspace' ? formatFooterShortcut('Reopen Closed Tab', 'reopen-closed-tab') : '',
    screen === 'connections' && hasWorkspace ? formatFooterShortcut('Workspace', 'close-tab') : '',
    screen === 'workspace' && (activeTab || !connectionTabs.length)
      ? formatFooterShortcut(activeTab ? 'Close Tab' : 'Connections', 'close-tab') : '',
  ].filter(Boolean);
  const mainTabId = splitPane ? splitPane.mainTabId : activeTabId;
  const mainTabs = connectionTabs.filter((tab) => !splitPane?.tabIds.includes(tab.id));
  const mainSplitRef = useRef<HTMLDivElement>(null);
  const feedbackOpen = useRef(false);

  function startSplitResize(e: React.MouseEvent) {
    const rect = mainSplitRef.current!.getBoundingClientRect();
    const side = splitPane?.side;
    const move = (ev: MouseEvent) => {
      if (side === 'up' || side === 'down') {
        const h = side === 'down' ? rect.bottom - ev.clientY : ev.clientY - rect.top;
        setSplitHeight(Math.max(120, Math.min(h, rect.height - 120)));
      } else {
        const w = side === 'right' ? rect.right - ev.clientX : ev.clientX - rect.left;
        setSplitWidth(Math.max(200, Math.min(w, rect.width - 200)));
      }
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    e.preventDefault();
  }

  const openFeedback = useCallback(() => {
    if (feedbackOpen.current) return;
    feedbackOpen.current = true;
    // Capture the original view before covering it with the feedback form.
    void api.feedback.capture().catch(() => null).then((screenshot) => setFeedback({ screenshot }));
  }, []);

  useEffect(() => {
    void loadProfiles().then(startWorkspace).catch((error) => useApp.getState().toast('error', errorInfo(error).message));
    const flush = () => useApp.getState().flushWorkspace();
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [loadProfiles, startWorkspace]);

  // The renderer also handles this command when the native menu has not been
  // rebuilt yet (for example after a renderer hot reload during development).
  useEffect(() => {
    if (settingsOpen || feedback || discardPrompt || workspaceBusy) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !matchesAccelerator(event, effectiveAccelerator('close-other-tabs', sc.overrides))) return;
      const state = useApp.getState();
      if (state.screen !== 'workspace' || !state.activeTabId) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) state.closeTabs(tabsForConnection(state).filter(({ id }) => id !== state.activeTabId).map(({ id }) => id), state.activeTabId);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sc.overrides, settingsOpen, feedback, discardPrompt, workspaceBusy]);

  useEffect(
    () =>
      onMenuCommand((cmd) => {
        if (cmd === 'close-window') {
          const state = useApp.getState();
          const saving = () => {
            const current = useApp.getState();
            return current.workspaceBusy || Object.values(current.gridDrafts).some((draft) => draft.saving) ||
              Object.values(current.unsavedStructureTabs).includes('saving');
          };
          if (saving()) {
            window.earthqlBridge.closeWindow(false);
            state.toast('info', 'Wait for the current operation to finish.');
          } else {
            void (async () => {
              const discard = !(Object.keys(state.gridDrafts).length || Object.keys(state.unsavedStructureTabs).length) || await state.confirmDiscard();
              const close = discard && !saving();
              if (close) useApp.getState().flushWorkspace();
              window.earthqlBridge.closeWindow(close);
            })();
          }
          return;
        }
        if (useApp.getState().workspaceBusy) return;
        if (cmd === 'undo' || cmd === 'redo') {
          const focused = document.activeElement;
          if (focused?.closest('[data-grid-cell-history]')) return;
          const editor = focused instanceof HTMLElement && focused.closest('.cm-editor');
          const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
          if (view) (cmd === 'undo' ? undoCodeMirror : redoCodeMirror)(view);
          else if (focused instanceof HTMLElement && (focused.isContentEditable || focused.matches('input, textarea'))) {
            document.execCommand(cmd);
          }
          return;
        }
        if (cmd === 'send-feedback') openFeedback();
        if (cmd === 'open-settings') setSettingsOpen(true);
        const s = useApp.getState();
        if (cmd === 'open-ask-ai' && !document.querySelector('[aria-modal="true"]')) {
          s.toggleAiSidebar();
        }
        if (cmd === 'save' && s.screen === 'workspace' && s.activeTabId) s.keepTab(s.activeTabId);
        if (cmd === 'new-connection') {
          s.setScreen('connections');
          useApp.setState({ editProfileId: undefined });
          setNewRequested((n) => n + 1);
        }
        if (cmd === 'new-sql-tab' && s.activeProfileId && s.connections[s.activeProfileId]) s.newSqlTab(s.activeProfileId);
        if (cmd === 'close-tab') {
          if (s.screen === 'connections') {
            if (Object.keys(s.connections).length > 0) s.setScreen('workspace');
          } else if (s.activeTabId) s.closeTab(s.activeTabId);
          else if (!tabsForConnection(s).length) s.setScreen('connections');
        }
        if (cmd === 'close-other-tabs' && s.screen === 'workspace' && s.activeTabId) {
          s.closeTabs(tabsForConnection(s).filter(({ id }) => id !== s.activeTabId).map(({ id }) => id), s.activeTabId);
        }
        if (cmd === 'close-all-tabs' && s.screen === 'workspace') s.closeTabs(tabsForConnection(s).map(({ id }) => id));
        if (cmd === 'reopen-closed-tab' && s.screen === 'workspace') s.reopenClosedTab();
        if (cmd === 'reconnect' && s.screen === 'workspace' && s.activeProfileId && s.connections[s.activeProfileId] && !s.connecting[s.activeProfileId]) {
          const id = s.activeProfileId;
          void s.connect(id).then((ok) => {
            const error = useApp.getState().connectErrors[id];
            if (ok) s.toast('ok', `Reconnected to ${connectionName(id)}.`);
            else if (error) s.toast('error', error.message);
          });
        }
        if (cmd === 'refresh' && s.activeTabId && s.screen === 'workspace') s.refreshTab(s.activeTabId);
        if (cmd === 'split-left' && s.activeTabId && s.screen === 'workspace') s.openSplit(s.activeTabId, 'left');
        if (cmd === 'split-right' && s.activeTabId && s.screen === 'workspace') s.openSplit(s.activeTabId, 'right');
        if (cmd === 'split-up' && s.activeTabId && s.screen === 'workspace') s.openSplit(s.activeTabId, 'up');
        if (cmd === 'split-down' && s.activeTabId && s.screen === 'workspace') s.openSplit(s.activeTabId, 'down');
      }),
    [openFeedback],
  );

  const splitVertical = splitPane?.side === 'up' || splitPane?.side === 'down';
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const refocusSidebarToggle = useRef(false);
  useLayoutEffect(() => {
    if (!refocusSidebarToggle.current) return;
    refocusSidebarToggle.current = false;
    sidebarToggleRef.current?.focus();
  }, [sidebarHidden]);

  const sidebarToggle = (
    <button type="button" className="btn small ghost no-drag workspace-sidebar-toggle footer-tooltip" data-tooltip="Toggle Sidebar"
      aria-label={localizeUiText(language, sidebarHidden ? 'Show sidebar' : 'Hide sidebar')}
      aria-controls="workspace-sidebar" aria-expanded={!sidebarHidden} ref={sidebarToggleRef}
      onClick={() => { refocusSidebarToggle.current = true; setSidebarHidden((hidden) => !hidden); }}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor">
        <rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 3v10" />
      </svg>
    </button>
  );
  const splitFirst = splitPane?.side === 'left' || splitPane?.side === 'up';
  const askAiButton = !aiSidebarOpen && (
    <button type="button" className="btn small no-drag footer-tooltip ask-ai-top-button"
      aria-controls="workspace-ai-sidebar" aria-expanded={false} aria-keyshortcuts={sc.aria('open-ask-ai')}
      data-tooltip={sc.hint('Ask AI', 'open-ask-ai')} onClick={() => useApp.getState().setAiSidebarOpen(true)}>
      <MaterialIcon name="askAi" />
      Ask AI
    </button>
  );
  const askAiInSplit = splitPane?.side === 'right' || splitPane?.side === 'up';
  const splitPaneEl = splitPane && (
    <div className={`split-pane${splitVertical ? ' vertical' : ''}${focusedPane === 'split' ? ' focused' : ''}`}
      style={splitVertical ? { height: splitHeight ?? undefined } : { width: splitWidth ?? undefined }}
      onPointerDownCapture={(event) => { if (!(event.target instanceof Element && event.target.closest('.new-sql-tab'))) focusPane('split'); }} onFocusCapture={(event) => { if (!event.target.closest('.new-sql-tab') && useApp.getState().focusedPane !== 'split') focusPane('split'); }}>
      <div className="panel-tab-bar"><TabBar pane="split" titlebarControl={sidebarHidden && splitFirst ? sidebarToggle : undefined} />
        <button type="button" className="btn ghost icon merge-panel" aria-label="Merge panels" title="Merge panels" onClick={closeSplit}>✕</button>
        {askAiInSplit && askAiButton}
      </div>
      <div className="tab-content" ref={setSplitHost}><PanelDropPreview key={draggedTabId ?? 'idle'} pane="split" /></div>
    </div>
  );
  const splitDividerEl = splitPaneEl && <div className={`split-divider${splitVertical ? ' row' : ''}`} role="separator" aria-label="Resize panels" aria-orientation={splitVertical ? 'horizontal' : 'vertical'} onMouseDown={startSplitResize} />;

  return (
    <div className="app">
      {import.meta.env.DEV && <DevCorner />}
      <div className="app-screen-stack" inert={workspaceBusy} aria-busy={workspaceBusy}>
        <div className={`app-content workspace-layer${aiSidebarOpen && aiExpanded ? ' ai-expanded' : ''}`} inert={screen !== 'workspace'}>
          <Sidebar hidden={sidebarHidden} expanded={aiSidebarOpen && aiExpanded}
            onShow={() => setSidebarHidden(false)} onCollapse={() => setSidebarHidden(true)}
            titlebarControl={sidebarHidden ? undefined : sidebarToggle} />
          <main id="workspace-main" className={sidebarHidden ? "main sidebar-collapsed" : "main"}>
            <div className={`main-split${splitPane ? ' has-split' : ''}${splitVertical ? ' vertical' : ''}`} ref={mainSplitRef}>
              {splitFirst && <>{splitPaneEl}{splitDividerEl}</>}
              <div className={`workspace-panel${focusedPane === 'main' ? ' focused' : ''}`} onPointerDownCapture={(event) => { if (!(event.target instanceof Element && event.target.closest('.new-sql-tab'))) focusPane('main'); }}
                onFocusCapture={(event) => { if (!event.target.closest('.new-sql-tab') && useApp.getState().focusedPane !== 'main') focusPane('main'); }}>
                <TabBar pane="main" titlebarControl={sidebarHidden && !splitFirst ? sidebarToggle : undefined}
                  endControl={!askAiInSplit ? askAiButton : undefined} />
                <div className="tab-content" ref={setMainHost}>
                <PanelDropPreview key={draggedTabId ?? 'idle'} pane="main" />
                {mainTabs.length === 0 && (openingConnections.length === 0 || activeProfileId) && (
                  <div className="welcome" style={{ height: '100%' }}>
                    <h2>{activeProfileId ? connectionName(activeProfileId) : 'EarthQL'}</h2>
                    <p><AppMessage id={activeProfileId ? 'app.pickDatabaseObject' : 'app.openConnectionToStart'} /></p>
                    <div className="row">
                      {activeProfileId && (
                        <button className="btn primary" onClick={() => newSqlTab(activeProfileId)}>
                          <UiLabel>New SQL Query</UiLabel>
                        </button>
                      )}
                      {activeProfileId && !aiSidebarOpen && (
                        <button type="button" className="btn" title={sc.hint('Ask AI', 'open-ask-ai')}
                          aria-keyshortcuts={sc.aria('open-ask-ai')} onClick={() => {
                          useApp.getState().setAiSidebarOpen(true);
                        }}>
                          <MaterialIcon name="askAi" />
                          Ask AI
                        </button>
                      )}
                      <button className="btn" onClick={() => setScreen('connections')}>
                        <UiLabel>Connections</UiLabel>
                      </button>
                    </div>
                    {activeProfileId && <p className="muted small"><AppMessage id="app.rightClickASchemaOrDatabaseToCreate" /></p>}
                  </div>
                )}
                </div>
              </div>
              {!splitFirst && <>{splitDividerEl}{splitPaneEl}</>}
            </div>
            {sidebarHidden && openingConnections.map((id) => {
              const profileId = workspaceUnavailable.find(({ sessionId }) => sessionId === id)?.profileId ?? id;
              const profile = profiles.find(({ profile }) => profile.id === profileId)?.profile;
              const name = profile?.name ?? connectionName(id);
              return <div className="row workspace-connection-progress" key={id}>
                <span className="row grow" role="status" aria-label={`Connecting to ${name}`}>
                  {profile && <DriverIcon driver={profile.driver} size={20} />}
                  {name}
                  <span className="row workspace-connection-dot" style={{ color: profile?.env.color || 'var(--accent)' }}>
                    <Spinner />
                  </span>
                </span>
                <button type="button" className="btn icon ghost" aria-label={`Stop connecting to ${name}`}
                  title="Stop connecting" onClick={() => void stopConnecting(id)}>
                  <MaterialIcon name="stop" />
                </button>
              </div>;
            })}
          </main>
          <WorkspaceAiSidebar tab={activeTab} profileId={aiProfileId} open={aiSidebarOpen}
            active={screen === 'workspace'} expanded={aiExpanded} onToggleExpanded={() => {
              if (!aiExpanded) setSidebarHidden(false);
              setAiExpanded(!aiExpanded);
            }} />
          {tabs.map((tab) => {
            if (!connections[tab.profileId]) return null;
            const inSplit = !!splitPane?.tabIds.includes(tab.id);
            const visible = tab.id === (inSplit ? splitPane?.tabId : mainTabId);
            return <MountedTab key={`${workspaceRevision}:${tab.id}`} tab={tab} host={inSplit ? splitHost : mainHost} visible={visible} active={screen === 'workspace' && visible && tab.id === activeTabId} />;
          })}
        </div>
        {screen === 'connections' && (
          <div className="app-content connections-layer">
            <ConnectionsScreen key={newRequested} initialNew={!editProfileId && newRequested > 0} initialProfileId={editProfileId}
              deferQuickStart={releaseNotesOpen} onOpenReleaseNotes={openReleaseNotes} />
          </div>
        )}
      </div>
      {workspaceBusy && <div className="workspace-opening" role="status"><UiLabel>Opening workspace…</UiLabel></div>}
      <footer className="app-footer" inert={workspaceBusy}>
        <FooterActions
          onSettings={() => setSettingsOpen(true)}
          onKeychain={() => setKeychainOpen(true)}
          onFeedback={openFeedback}
          onReleaseNotes={openReleaseNotes}
        />
        <WorkspacesMenu />
        <div className="footer-hints">
          <span className="footer-shortcut-hint">
            {footerHints.map((hint) => <span key={hint}>{hint}</span>)}
          </span>
        </div>
        <UpdateButton />
        <div className="footer-tools">
          <AppLanguageMenu />
          <NotificationsButton />
        </div>
      </footer>
      <div className="toasts">
        {toasts.map((t) => (
          <button type="button" key={t.id} className={`toast ${t.kind}`}
            aria-label={`${localizeUiText(language, 'Dismiss notification')}: ${formatAppNotice(language, t.text)}`}
            title={localizeUiText(language, 'Dismiss notification')}
            onClick={() => useApp.getState().dismissToast(t.id)}>
            {formatAppNotice(language, t.text)}
          </button>
        ))}
      </div>
      {discardPrompt && (
        <Modal narrow title="Unsaved changes" onClose={() => resolveDiscard(false)} footer={<>
          <button className="btn" autoFocus onClick={() => resolveDiscard(false)}><UiLabel>Cancel</UiLabel></button>
          <button className="btn danger" onClick={() => resolveDiscard(true)}><UiLabel>Discard changes</UiLabel></button>
        </>}>
          <p><UiLabel>Discard all changes?</UiLabel></p>
          <p className="muted small"><AppMessage id="app.yourUnsavedDataAndStructureChangesWillBe" /></p>
          <div className="discard-save-tip">Save your changes with {sc.label('save') && <><Keys keys={sc.label('save')} /> or </>}the <strong><UiLabel>Save</UiLabel></strong> button above the table.</div>
        </Modal>
      )}
      {feedback && <FeedbackDialog screenshot={feedback.screenshot} onClose={() => { feedbackOpen.current = false; setFeedback(null); }} />}
      {releaseNotesOpen && <ReleaseNotesDialog version={appVersion} onClose={dismissReleaseNotes} />}
      <KeychainUpdateDialog deferred={releaseNotesOpen}
        manualIds={keychainOpen ? profiles.map(({ profile }) => profile.id) : undefined}
        onManualClose={() => setKeychainOpen(false)} />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
