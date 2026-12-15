import { APP_FONT_KEY, DEFAULT_APP_FONT, applyAppFont, readAppFont, type AppFont } from './appearance-font';
import type { AppMessageReference } from '../../shared/ui-labels';
import { THEME_OPTIONS } from './themes';
import { create } from 'zustand';
import type { ColumnDefault, ErrorInfo, ExecContext, Filter, GridRowDelete, GridRowUpdate, InsertCell, ObjectKind, ObjectPath, Sort, TreeNode } from '@earthql/core';
import type { OpenConnection, ProfileSummary } from '../../shared/api';
import { sanitizeOverrides, type KeybindingOverrides } from '../../shared/keybindings';
import { api, errorInfo, uid } from './api';
import { assignTabGroup, type TabGroup } from './tab-groups';
import { treeNodeKey } from './tree-selection';
import { parseTableGroups, type TableGroup } from './table-groups';
import {
  EMPTY_CONNECTION_TABS, EMPTY_WORKSPACE, loadWorkspaces, startupWorkspace, writeWorkspaces,
  type ConnectionTabs, type LastWorkspace, type WorkspaceConnection, type WorkspaceLibrary, type WorkspaceSession, type WorkspaceStartup,
} from './workspaces';
import { addConnectionsToGroup, connectionBlocks, connectionTabGroup, groupConnectionsInLayout, moveConnectionBlock, moveConnectionInLayout, separateConnections, type ConnectionDropZone, type ConnectionTabGroup } from './connection-tab-groups';
import { parseTableFavorites, updateTableFavorites, type FavoriteEntry } from './table-favorites';

export interface LiveConnection extends OpenConnection {
  /** 'lost' after a network error; the user can reconnect. */
  status: 'connected' | 'lost';
}

export interface CreateTabDraft {
  top: string;
  schema: string;
  name: string;
  ifNotExists: boolean;
  cols: {
    key: number;
    name: string;
    baseType: string;
    params: string;
    custom: string;
    nullable: boolean;
    primaryKey: boolean;
    defaultKind: ColumnDefault['kind'];
    defaultValue: string;
  }[];
}

export type Tab = { customTitle?: string; refreshVersion?: number; preview?: boolean } & (
  | { id: string; kind: 'table'; profileId: string; object: ObjectPath; objectKind: ObjectKind; initialView?: 'data' | 'structure'; initialFilters?: Filter[]; browse?: { filters: Filter[]; sort?: Sort } }
  | { id: string; kind: 'sql'; profileId: string; title: string; initialSql: string; context: ExecContext; rowLimit?: number; aiOpen?: boolean }
  | { id: string; kind: 'create'; profileId: string; container: Partial<ObjectPath>; draft?: CreateTabDraft }
);

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
export type NewTab = DistributiveOmit<Tab, 'id'> & { id?: string };

/** A practical "no cap" sentinel: the SQL itself is never rewritten, this just stops the client
 *  from capping how many rows it pulls from the (already streaming) cursor. */
export const NO_LIMIT = Number.MAX_SAFE_INTEGER;
export const LIMITS = [100, 500, 1000, 5000, 10000, 50000, 100000, 500000];

export const MAX_CLOSED_TABS = 25;

export type Theme = 'system' | 'light' | 'dark' | 'white' | 'slate' | 'sepia' | 'midnight' | 'graphite' | 'rose' | 'mist' | 'forest' | 'ember' | 'deep-teal';
export type UiStyle = 'classic' | 'modern';

export type PaneId = 'main' | 'split';

export interface SplitPane {
  tabId: string;
  tabIds: string[];
  mainTabId: string | null;
  side: 'left' | 'right' | 'up' | 'down';
}

export type NotificationCategory = 'Update' | 'Import' | 'Export';
export interface AppNotification {
  id: string;
  category: NotificationCategory;
  text: string | AppMessageReference;
  timestamp: number;
  read: boolean;
  status?: 'running' | 'stopping' | 'done';
  stop?: () => Promise<void>;
  path?: string;
}

export interface Toast {
  id: string;
  kind: 'ok' | 'error' | 'info';
  text: string | AppMessageReference;
}

export interface GridDraft {
  rows: Record<string, GridRowUpdate>;
  inserts?: { id: string; restoreIdentity?: boolean; values: Record<string, InsertCell> }[];
  /** Existing-row deletions awaiting Save; staging a deletion supersedes that row's edits. */
  deletes?: Record<string, GridRowDelete>;
  saving?: boolean;
  error?: ErrorInfo;
}

interface AppState {
  workspaceLibrary: WorkspaceLibrary;
  workspaceId: string | null;
  workspaceRevision: number;
  workspaceBusy: boolean;
  workspaceStarted: boolean;
  workspaceUnavailable: WorkspaceConnection[];
  workspaceOperations: Record<string, true>;
  connectionTabs: Record<string, ConnectionTabs>;
  connectionTabGroups: ConnectionTabGroup[];
  startWorkspace(): Promise<void>;
  openWorkspace(target: LastWorkspace): Promise<boolean>;
  newWorkspace(name: string): Promise<boolean>;
  saveWorkspaceAs(name: string): boolean;
  renameWorkspace(id: string, name: string): boolean;
  duplicateWorkspace(id: string): boolean;
  deleteWorkspace(id: string): Promise<boolean>;
  flushWorkspace(): void;
  setWorkspaceStartup(startup: WorkspaceStartup, startupId?: string): void;
  setWorkspaceOperation(id: string, running: boolean): void;
  setSqlDraft(id: string, changes: { initialSql?: string; context?: ExecContext; rowLimit?: number; aiOpen?: boolean }): void;
  aiSidebarOpen: boolean;
  setAiSidebarOpen(open: boolean): void;
  toggleAiSidebar(): void;
  moveSqlTab(id: string, profileId: string): void;
  draggedTabId: string | null;
  draggedTabWidth: number;
  setDraggedTabId(id: string | null, width?: number): void;
  sidebarWidth: number;
  setSidebarWidth(width: number): void;
  favoritesHeight: number;
  setFavoritesHeight(height: number): void;
  bookmarksExpanded: Record<string, boolean>;
  setBookmarksExpanded(profileId: string, expanded: boolean): void;
  sidebarSection: 'items' | 'queries' | 'history';
  setSidebarSection(section: 'items' | 'queries' | 'history'): void;
  profiles: ProfileSummary[];
  connections: Record<string, LiveConnection>;
  sidebarConnectionOrder: string[];
  moveConnection(sourceIds: string | string[], targetId: string, zone: ConnectionDropZone, outsideGroup?: boolean): void;
  groupSelectedConnections(sessionIds: string[]): void;
  moveConnectionGroup(groupId: string, targetId: string, after: boolean): void;
  separateConnection(id: string): void;
  ungroupConnections(groupId: string): void;
  addOtherOpenConnectionsToGroup(groupId: string): void;
  tableGroups: TableGroup[];
  saveTableGroups(groups: TableGroup[]): boolean;
  connecting: Record<string, boolean>;
  connectErrors: Record<string, ErrorInfo | undefined>;
  activeProfileId: string | null;
  screen: 'connections' | 'workspace';
  tabs: Tab[];
  activeTabId: string | null;
  /** Most-recently-closed last; capped at MAX_CLOSED_TABS. */
  closedTabs: Tab[];
  reopenClosedTab(): void;
  /** Two independent tab panels share one resizable divider. */
  focusedPane: PaneId;
  focusPane(pane: PaneId): void;
  moveTabToPane(tabId: string, pane: PaneId): void;
  splitPane: SplitPane | null;
  openSplit(tabId: string, side: SplitPane['side']): void;
  closeSplit(): void;
  tabGroups: TabGroup[];
  gridDrafts: Record<string, GridDraft>;
  unsavedStructureTabs: Record<string, true | 'saving'>;
  /** Bumped to make the sidebar reload a container node: key = profileId + path */
  treeRefresh: Record<string, number>;
  /** Tables/views pinned to the top of their sidebar list (persisted). Keys from pinnedTableKey(). */
  pinnedTables: string[];
  setTablePinned(profileId: string, nodes: TreeNode[], pinned: boolean): void;
  tableFavorites: FavoriteEntry[];
  setTableFavorites(profileId: string, nodes: TreeNode[], favorite: boolean): void;
  saveTableFavorites(entries: FavoriteEntry[]): boolean;
  toasts: Toast[];
  notifications: AppNotification[];
  addNotification(category: NotificationCategory, text: string | AppMessageReference): void;
  updateNotification(id: string, changes: Partial<AppNotification>): void;
  markNotificationsRead(): void;
  sqlCounter: number;
  /** Which action the SQL toolbar's Run button performs by default (persisted, app-wide). */
  sqlRunDefault: 'current' | 'all';
  setSqlRunDefault(mode: 'current' | 'all'): void;
  /** Row limit a newly opened SQL tab starts with (persisted). */
  defaultRowLimit: number;
  setDefaultRowLimit(limit: number): void;
  /** Whether Beautify upper-cases SQL keywords (persisted). */
  beautifyUppercase: boolean;
  setBeautifyUppercase(uppercase: boolean): void;
  /** Whether exports skip the progress dialog and run in the background right away (persisted). */
  exportInBackground: boolean;
  setExportInBackground(background: boolean): void;
  /** Whether a success dialog appears when a foreground export completes (persisted). */
  exportSuccessDialog: boolean;
  setExportSuccessDialog(show: boolean): void;
  /** Color theme (persisted; 'system' follows the OS). */
  theme: Theme;
  autoThemes: AutoThemes;
  setAutoTheme(appearance: keyof AutoThemes, theme: Theme): void;
  setTheme(theme: Theme): void;
  /** Visual style, independent of the color theme (persisted). */
  uiStyle: UiStyle;
  setUiStyle(style: UiStyle): void;
  appFont: AppFont;
  setAppFont(font: AppFont): void;
  /** Shortcuts the user changed from the defaults in shared/keybindings (persisted). null = unbound. */
  keybindings: KeybindingOverrides;
  /** Pass null to unbind; pass undefined-equivalent via resetKeybinding to restore the default. */
  setKeybinding(id: string, accelerator: string | null): void;
  /** Rebinds several shortcuts in one step (used to swap or steal a conflicting shortcut). */
  setKeybindings(changes: KeybindingOverrides): void;
  resetKeybinding(id: string): void;
  resetAllKeybindings(): void;
  saveKeybindings(overrides: KeybindingOverrides): boolean;
  discardPrompt: { resolve: (discard: boolean) => void } | null;
  confirmDiscard(): Promise<boolean>;
  resolveDiscard(discard: boolean): void;

  backupVersion: number;
  gridHistoryVersion: number;
  loadProfiles(): Promise<void>;
  moveProfile(sourceId: string | string[], targetId: string, after: boolean): void;
  connect(profileId: string): Promise<boolean>;
  stopConnecting(sessionId: string): Promise<void>;
  openSeparate(sessionId: string, name: string): Promise<void>;
  disconnect(session: string | string[]): Promise<void>;
  disconnectProfile(profileId: string): Promise<boolean>;
  markLost(profileId: string): void;
  editProfileId?: string;
  setScreen(s: AppState['screen']): void;
  setActiveProfile(id: string): void;
  openTab(tab: NewTab, forceNew?: boolean): string;
  keepTab(id: string): void;
  setTableBrowse(id: string, browse: { filters: Filter[]; sort?: Sort }): void;
  setCreateDraft(id: string, draft: CreateTabDraft): void;
  setTableView(id: string, view: 'data' | 'structure'): void;
  closeTab(id: string): void;
  closeTabs(ids: string[], keepId?: string): void;
  renameTab(id: string, title: string): void;
  refreshTab(id: string, preserveDrafts?: boolean): Promise<void>;
  activateTab(id: string): void;
  moveTab(sourceId: string | string[], targetId: string, after: boolean): void;
  moveTabsToGroup(ids: string[], groupId: string | null): void;
  createTabGroup(name: string, tabIds: string[], color: string): string;
  renameTabGroup(id: string, name: string): void;
  setTabGroupColor(id: string, color: string): void;
  toggleTabGroupCollapsed(id: string): void;
  removeTabGroup(id: string): void;
  setGridDraft(id: string, draft: GridDraft | undefined): void;
  newSqlTab(profileId: string, sql?: string, context?: ExecContext, options?: string | { title?: string; openAi?: boolean }): string;
  refreshTree(profileId: string, container: Partial<ObjectPath>): void;
  dismissToast(id: string): void;
  toast(kind: Toast['kind'], text: string | AppMessageReference, category?: NotificationCategory): void;
}

export const containerKey = (profileId: string, p: Partial<ObjectPath>) =>
  `${profileId}|${p.catalog ?? ''}|${p.database ?? ''}|${p.schema ?? ''}`;

export const pinnedTableKey = (profileId: string, node: Pick<TreeNode, 'kind' | 'path'>) =>
  `${profileId}|${treeNodeKey(node)}`;

function loadPinnedTables(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem('earthql.pinnedTables') ?? '[]');
    return Array.isArray(raw) && raw.every((item) => typeof item === 'string') ? raw : [];
  } catch {
    return [];
  }
}

function loadSqlRunDefault(): 'current' | 'all' {
  try {
    return localStorage.getItem('earthql.sqlRunDefault') === 'all' ? 'all' : 'current';
  } catch {
    return 'current';
  }
}

function loadDefaultRowLimit(): number {
  try {
    const raw = localStorage.getItem('earthql.defaultRowLimit');
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : 1000;
  } catch {
    return 1000;
  }
}

function loadBeautifyUppercase(): boolean {
  try {
    return localStorage.getItem('earthql.beautifyUppercase') !== 'false';
  } catch {
    return true;
  }
}

function loadExportInBackground(): boolean {
  try {
    return localStorage.getItem('earthql.exportInBackground') === 'true';
  } catch {
    return false;
  }
}

function loadExportSuccessDialog(): boolean {
  try {
    return localStorage.getItem('earthql.exportSuccessDialog') !== 'false';
  } catch {
    return true;
  }
}

function loadKeybindings(): KeybindingOverrides {
  try {
    return sanitizeOverrides(JSON.parse(localStorage.getItem('earthql.keybindings') ?? '{}'));
  } catch {
    return {};
  }
}

function loadSidebarConnectionOrder(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('earthql.sidebarConnectionOrder') ?? '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))] : [];
  } catch (error) {
    console.warn('Sidebar connection order could not be restored.', error);
    return [];
  }
}

function loadTableGroups(): TableGroup[] {
  try {
    return parseTableGroups(localStorage.getItem('earthql.tableGroups'));
  } catch (error) {
    console.warn('Sidebar table groups could not be restored.', error);
    return [];
  }
}

function loadTableFavorites(): FavoriteEntry[] {
  try {
    return parseTableFavorites(localStorage.getItem('earthql.tableFavorites'));
  } catch (error) {
    console.warn('Table bookmarks could not be restored.', error);
    return [];
  }
}

function loadBookmarksExpanded(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('earthql.bookmarksExpanded') ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
  } catch (error) {
    console.warn('Bookmarks visibility could not be restored.', error);
    return {};
  }
}

function sidebarOrderForMove(state: AppState): string[] {
  const openIds = Object.keys(state.connections);
  const retained = new Set([...openIds, ...state.profiles.map(({ profile }) => profile.id),
    ...state.workspaceUnavailable.map(({ sessionId }) => sessionId)]);
  return [...new Set([...state.sidebarConnectionOrder.filter((id) => retained.has(id)), ...openIds])];
}

function saveSidebarConnectionOrder(state: AppState, order: string[]) {
  try {
    localStorage.setItem('earthql.sidebarConnectionOrder', JSON.stringify(order));
  } catch {
    state.toast('error', 'Sidebar connection order could not be saved.');
  }
}

/** Keep saved session order, ignore closed sessions, and append newly opened connections. */
export function orderedConnectionIds(connections: Record<string, LiveConnection>, order: string[]): string[] {
  return [...new Set([...order, ...Object.keys(connections)])].filter((id) => Object.hasOwn(connections, id));
}

function commitKeybindings(next: KeybindingOverrides): boolean {
  const { toast } = useApp.getState();
  try {
    if (Object.keys(next).length) localStorage.setItem('earthql.keybindings', JSON.stringify(next));
    else localStorage.removeItem('earthql.keybindings');
  } catch {
    toast('error', 'Shortcuts could not be saved.');
    return false;
  }
  useApp.setState({ keybindings: next });
  api.keybindings.apply(next).catch(() => toast('error', 'Shortcuts could not be applied to the menu.'));
  return true;
}

const THEMES = THEME_OPTIONS.map(({ id }) => id);

function loadTheme(): Theme {
  try {
    const raw = localStorage.getItem('earthql.theme');
    return (THEMES as string[]).includes(raw ?? '') ? (raw as Theme) : 'system';
  } catch {
    return 'system';
  }
}

type AutoThemes = Record<'light' | 'dark', Theme>;
const defaultAutoThemes: AutoThemes = { light: 'light', dark: 'dark' };
const appearance = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined;

function loadAutoThemes(): AutoThemes {
  try {
    const stored = JSON.parse(localStorage.getItem('earthql.autoThemes') ?? '{}');
    return {
      light: THEME_OPTIONS.find((option) => option.group === 'light' && option.id === stored?.light)?.id ?? 'light',
      dark: THEME_OPTIONS.find((option) => option.group === 'dark' && option.id === stored?.dark)?.id ?? 'dark',
    };
  } catch { return defaultAutoThemes; }
}

function applyTheme(theme: Theme, autoThemes: AutoThemes) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme === 'system' ? autoThemes[appearance?.matches ? 'dark' : 'light'] : theme;
  }
}

function loadUiStyle(): UiStyle {
  try {
    return localStorage.getItem('earthql.uiStyle') === 'classic' ? 'classic' : 'modern';
  } catch {
    return 'modern';
  }
}

function applyUiStyle(style: UiStyle) {
  if (typeof document !== 'undefined') document.documentElement.dataset.uiStyle = style;
}

function opened(state: AppState, sessionId: string, connection: OpenConnection): Partial<AppState> {
  const root = containerKey(sessionId, {});
  const selection = selectConnection(state, sessionId);
  const view = selection.activeTabId === undefined && !state.activeTabId && !state.splitPane
    ? restoreConnectionTabs(tabsInScope(state, state.tabs, sessionId), state) : {};
  return {
    connections: { ...state.connections, [sessionId]: { ...connection, status: 'connected' } },
    ...selection, ...view,
    workspaceStarted: true,
    screen: 'workspace',
    treeRefresh: { ...state.treeRefresh, [root]: (state.treeRefresh[root] ?? 0) + 1 },
  };
}

type TabScopeState = Pick<AppState, 'activeProfileId' | 'connectionTabGroups' | 'workspaceUnavailable'>;

function tabScopeKey(groups: ConnectionTabGroup[], id: string | null): string | null {
  const group = connectionTabGroup(groups, id);
  return group ? `group:${group.id}` : id;
}

function tabsInScope(state: TabScopeState, tabs: Tab[], id = state.activeProfileId): Tab[] {
  if (!id) return [];
  const ids = new Set(connectionTabGroup(state.connectionTabGroups, id)?.sessionIds ?? [id]);
  for (const item of state.workspaceUnavailable) ids.delete(item.sessionId);
  return tabs.filter((tab) => ids.has(tab.profileId));
}

export function tabsForConnection(state: TabScopeState & Pick<AppState, 'tabs'>): Tab[] {
  return tabsInScope(state, state.tabs);
}

function rememberConnectionTabs(state: AppState): Record<string, ConnectionTabs> {
  const { activeProfileId, activeTabId, splitPane, focusedPane, connectionTabs, connectionTabGroups } = state;
  const key = tabScopeKey(connectionTabGroups, activeProfileId);
  return key ? { ...connectionTabs, [key]: { activeTabId, splitPane, focusedPane } } : connectionTabs;
}

function restoreConnectionTabs(available: Tab[], saved?: ConnectionTabs): ConnectionTabs {
  if (!saved) return { ...EMPTY_CONNECTION_TABS, activeTabId: available.at(-1)?.id ?? null };
  const activeTabId = available.find((tab) => tab.id === saved.activeTabId)?.id ?? available.at(-1)?.id ?? null;
  const panes = remainingPanes(saved, available, activeTabId);
  const emptyMain = saved.focusedPane === 'main' && !saved.activeTabId && panes.splitPane?.mainTabId === null;
  return {
    ...EMPTY_CONNECTION_TABS, activeTabId, ...panes,
    ...(emptyMain ? { activeTabId: null, focusedPane: 'main' as const } : {}),
  };
}

function selectConnection(state: AppState, id: string | null): Partial<AppState> {
  const key = tabScopeKey(state.connectionTabGroups, id);
  if (key === tabScopeKey(state.connectionTabGroups, state.activeProfileId)) return { activeProfileId: id };
  const connectionTabs = rememberConnectionTabs(state);
  const available = tabsInScope(state, state.tabs, id);
  return { ...restoreConnectionTabs(available, key ? connectionTabs[key] : undefined), activeProfileId: id, connectionTabs };
}

function changeConnectionTabGroups(state: AppState, connectionTabGroups: ConnectionTabGroup[]): Partial<AppState> {
  const available = tabsForConnection({ ...state, connectionTabGroups });
  const view = restoreConnectionTabs(available, state);
  const connectionTabs = { ...rememberConnectionTabs(state) };
  for (const group of state.connectionTabGroups) {
    if (!connectionTabGroups.some(({ id }) => id === group.id)) delete connectionTabs[`group:${group.id}`];
  }
  return { ...view, connectionTabs, connectionTabGroups };
}

function captureWorkspace(state: AppState): WorkspaceSession {
  const connections = [...state.workspaceUnavailable, ...orderedConnectionIds(state.connections, state.sidebarConnectionOrder)
    .map((id) => state.connections[id])].map(({ sessionId, profileId, scope }) => ({ sessionId, profileId, scope }));
  return {
    connections, activeProfileId: state.activeProfileId, tabs: state.tabs, tabGroups: state.tabGroups,
    closedTabs: state.closedTabs, connectionTabGroups: state.connectionTabGroups,
    sidebarConnectionOrder: [...new Set([...state.sidebarConnectionOrder, ...connections.map(({ sessionId }) => sessionId)])],
    connectionTabs: rememberConnectionTabs(state), sqlCounter: state.sqlCounter,
  };
}

function workspaceRecord(state: AppState, session: WorkspaceSession): WorkspaceLibrary {
  const id = state.workspaceId;
  return {
    ...state.workspaceLibrary, last: { id, session },
    ...(id === null ? { defaultSession: session } : {}),
    saved: state.workspaceLibrary.saved.map((workspace) => workspace.id === id ? { ...workspace, session } : workspace),
  };
}

function saveWorkspaceLibrary(library: WorkspaceLibrary, silent = false): boolean {
  try {
    writeWorkspaces(library);
  } catch {
    if (!silent) useApp.getState().toast('error', 'Workspace could not be saved.');
    return false;
  }
  useApp.setState({ workspaceLibrary: library });
  return true;
}

function workspaceBlocked(state: AppState): boolean {
  return Object.values(state.connecting).some(Boolean) || Object.keys(state.workspaceOperations).length > 0 ||
    state.notifications.some(({ status }) => status === 'running' || status === 'stopping') ||
    Object.values(state.gridDrafts).some((draft) => draft.saving) || Object.values(state.unsavedStructureTabs).includes('saving');
}

let startupHandled = false;
let workspaceSaveTimer: ReturnType<typeof setTimeout> | undefined;

async function canDisconnect(state: AppState, sessionIds: string[]) {
  const tabs = state.tabs.filter((tab) => sessionIds.includes(tab.profileId));
  const drafts = tabs.map(({ id }) => state.gridDrafts[id]).filter(Boolean);
  const structure = tabs.map(({ id }) => state.unsavedStructureTabs[id]).filter(Boolean);
  if (drafts.some((draft) => draft.saving) || structure.includes('saving')) {
    state.toast('info', 'Wait for the cell changes to finish saving.');
    return false;
  }
  return !(drafts.length || structure.length) || await state.confirmDiscard();
}

/** Clears `collapsed` on the group containing `tabId`, if any, so activating a tab never leaves it hidden. */
function expandGroupOf(groups: TabGroup[], tabId: string): TabGroup[] {
  return groups.map((group) => group.collapsed && group.tabIds.includes(tabId) ? { ...group, collapsed: false } : group);
}

/** Removes the given tab ids from every group and drops any group left with none. */
function withoutTabs(groups: TabGroup[], removedIds: string[]): TabGroup[] {
  return assignTabGroup(groups, removedIds, null).filter((group) => group.tabIds.length > 0);
}

/** Keep pane selections valid when tabs close or a connection disconnects. */
function remainingPanes(state: ConnectionTabs, tabs: Tab[], activeId: string | null): Partial<ConnectionTabs> {
  const split = state.splitPane;
  if (!split) return { focusedPane: 'main' };
  const tabIds = split.tabIds.filter((id) => tabs.some((tab) => tab.id === id));
  if (!tabIds.length) return { splitPane: null, focusedPane: 'main' };
  const main = tabs.filter((tab) => !tabIds.includes(tab.id));
  const mainTabId = main.find((tab) => tab.id === split.mainTabId)?.id ?? main.at(-1)?.id ?? null;
  const tabId = tabIds.includes(split.tabId) ? split.tabId : tabIds.at(-1)!;
  // Prefer the next tab in the panel that had focus.
  const selected = tabs.some((tab) => tab.id === state.activeTabId)
    ? activeId : state.focusedPane === 'split' ? tabId : mainTabId ?? tabId;
  return { splitPane: { ...split, tabIds, tabId, mainTabId }, activeTabId: selected,
    focusedPane: selected && tabIds.includes(selected) ? 'split' : 'main',
  };
}

function disconnected(state: AppState, sessionIds: string[]): Partial<AppState> {
  const closing = new Set(sessionIds);
  const connections = Object.fromEntries(Object.entries(state.connections).filter(([id]) => !closing.has(id)));
  const tabs = state.tabs.filter((tab) => !closing.has(tab.profileId));
  const removedTabIds = state.tabs.filter((tab) => closing.has(tab.profileId)).map((tab) => tab.id);
  const activeProfileId = state.activeProfileId && !closing.has(state.activeProfileId)
    ? state.activeProfileId : connectionTabGroup(state.connectionTabGroups, state.activeProfileId)?.sessionIds.find((id) => connections[id])
      ?? Object.keys(connections)[0] ?? null;
  const workspaceUnavailable = state.workspaceUnavailable.filter(({ sessionId }) => !closing.has(sessionId));
  // Scoped sessions receive a new identity if opened separately again. Saved profile IDs can rejoin their groups.
  const expired = sessionIds.filter((id) => state.connections[id]?.scope || state.workspaceUnavailable.some((item) => item.sessionId === id && item.scope));
  const connectionTabGroups = separateConnections(state.connectionTabGroups, expired);
  const next = { ...state, tabs, workspaceUnavailable, connectionTabGroups };
  const sameScope = tabScopeKey(state.connectionTabGroups, state.activeProfileId) === tabScopeKey(connectionTabGroups, activeProfileId);
  const selection = sameScope || activeProfileId === state.activeProfileId
    ? { ...restoreConnectionTabs(tabsInScope(next, tabs, activeProfileId), state), activeProfileId }
    : selectConnection(next, activeProfileId);
  const connectionTabs = Object.fromEntries(Object.entries(selection.connectionTabs ?? state.connectionTabs).filter(([id]) => !closing.has(id)));
  return {
    ...selection, connections, tabs, connectionTabs, connectionTabGroups, workspaceUnavailable,
    closedTabs: state.closedTabs.filter((tab) => !closing.has(tab.profileId)),
    gridDrafts: Object.fromEntries(tabs.flatMap(({ id }) => state.gridDrafts[id] ? [[id, state.gridDrafts[id]]] : [])),
    unsavedStructureTabs: Object.fromEntries(tabs.flatMap(({ id }) =>
      state.unsavedStructureTabs[id] ? [[id, state.unsavedStructureTabs[id]]] : [])),
    treeRefresh: Object.fromEntries(Object.entries(state.treeRefresh).filter(([key]) => !closing.has(key.split('|', 1)[0]))),
    screen: Object.keys(connections).length ? state.screen : 'connections',
    tabGroups: withoutTabs(state.tabGroups, removedTabIds),
  };
}

export const MIN_SIDEBAR_WIDTH = 200;

function loadSidebarWidth() {
  try {
    const width = Number(localStorage.getItem('earthql.sidebarWidth'));
    return Number.isFinite(width) && width >= 200 ? Math.min(480, width) : 272;
  } catch { return 272; }
}

function loadFavoritesHeight() {
  try {
    const height = Number(localStorage.getItem('earthql.favoritesHeight'));
    return Number.isFinite(height) && height >= 64 ? height : 210;
  } catch { return 210; }
}

function loadAppFont() {
  try { return readAppFont(localStorage.getItem(APP_FONT_KEY)); }
  catch { return DEFAULT_APP_FONT; }
}

export async function reloadBackupSettings() {
  const theme = loadTheme();
  const autoThemes = loadAutoThemes();
  const uiStyle = loadUiStyle();
  const appFont = loadAppFont();
  const keybindings = loadKeybindings();
  applyTheme(theme, autoThemes);
  applyUiStyle(uiStyle);
  applyAppFont(appFont);
  useApp.setState((state) => ({
    theme, autoThemes, uiStyle, appFont, keybindings,
    sidebarWidth: loadSidebarWidth(),
    favoritesHeight: loadFavoritesHeight(),
    bookmarksExpanded: loadBookmarksExpanded(),
    tableGroups: loadTableGroups(),
    tableFavorites: loadTableFavorites(),
    pinnedTables: loadPinnedTables(),
    sidebarConnectionOrder: loadSidebarConnectionOrder(),
    sqlRunDefault: loadSqlRunDefault(),
    defaultRowLimit: loadDefaultRowLimit(),
    beautifyUppercase: loadBeautifyUppercase(),
    exportInBackground: loadExportInBackground(),
    exportSuccessDialog: loadExportSuccessDialog(),
    backupVersion: state.backupVersion + 1,
  }));
  const { loadProfiles } = useApp.getState();
  await Promise.all([loadProfiles(), api.keybindings.apply(keybindings)]);
}

const initialTheme = loadTheme();
const initialAutoThemes = loadAutoThemes();
applyTheme(initialTheme, initialAutoThemes);
const initialUiStyle = loadUiStyle();
applyUiStyle(initialUiStyle);
const initialAppFont = loadAppFont();
applyAppFont(initialAppFont);

const connectionAttempts = new Map<string, { stopping: boolean }>();

export const useApp = create<AppState>((set, get) => ({
  workspaceLibrary: loadWorkspaces(),
  workspaceId: null,
  workspaceRevision: 0,
  workspaceBusy: false,
  workspaceStarted: false,
  workspaceUnavailable: [],
  workspaceOperations: {},
  connectionTabs: {},
  connectionTabGroups: [],
  async startWorkspace() {
    if (startupHandled) return;
    startupHandled = true;
    const target = startupWorkspace(get().workspaceLibrary);
    if (target) await get().openWorkspace(target);
  },
  async openWorkspace(target) {
    const state = get();
    if (state.workspaceBusy || state.discardPrompt) return false;
    if (workspaceBlocked(state)) {
      state.toast('info', 'Wait for the current connection or database operation to finish.');
      return false;
    }
    const sameWorkspace = state.workspaceStarted && target.id === state.workspaceId;
    if (!sameWorkspace && (Object.keys(state.gridDrafts).length || Object.keys(state.unsavedStructureTabs).length)) {
      if (!await state.confirmDiscard()) return false;
      const current = get();
      if (current.workspaceBusy || current.workspaceId !== state.workspaceId || workspaceBlocked(current)) return false;
    }

    // Keep the latest edits when opening the current workspace or retrying its connections.
    const current = get();
    const session = sameWorkspace ? captureWorkspace(current) : target.session;
    if (!sameWorkspace) current.flushWorkspace();
    set({ workspaceBusy: true });
    try {
      // Each workspace opens its own database sessions. Keep live sessions only when reopening the current workspace.
      if (!sameWorkspace) await Promise.allSettled(Object.keys(current.connections).map((id) => api.connection.close(id)));
      const connections: AppState['connections'] = sameWorkspace
        ? Object.fromEntries(Object.entries(current.connections).filter(([, conn]) => conn.status === 'connected'))
        : {};
      const connectErrors: AppState['connectErrors'] = {};
      const unavailable = await Promise.all(session.connections.map(async (item) => {
        const { sessionId, profileId, scope } = item;
        if (connections[sessionId]?.status === 'connected') return null;
        try {
          const connection = await api.connection.open(profileId, scope ? { sessionId, scope } : undefined);
          connections[sessionId] = { ...connection, status: 'connected' };
          return null;
        } catch (error) {
          connectErrors[sessionId] = errorInfo(error);
          if (sameWorkspace && current.connections[sessionId]) await api.connection.close(sessionId).catch(() => undefined);
          return item;
        }
      }));
      const workspaceUnavailable = unavailable.filter((item): item is WorkspaceConnection => item !== null);
      const activeProfileId = session.activeProfileId && connections[session.activeProfileId]
        ? session.activeProfileId : session.connections.find(({ sessionId }) => connections[sessionId])?.sessionId ?? null;
      const tabs = session.tabs;
      const connectionTabGroups = session.connectionTabGroups ?? [];
      const next = { ...current, ...EMPTY_CONNECTION_TABS, activeProfileId: null, tabs, connectionTabGroups,
        workspaceUnavailable, connectionTabs: session.connectionTabs };
      set({
        ...EMPTY_CONNECTION_TABS, ...selectConnection(next, activeProfileId), workspaceId: target.id, connections,
        sidebarConnectionOrder: session.sidebarConnectionOrder ?? session.connections.map(({ sessionId }) => sessionId),
        workspaceUnavailable, connectErrors, connecting: {}, tabs, tabGroups: session.tabGroups, closedTabs: session.closedTabs,
        connectionTabs: session.connectionTabs, connectionTabGroups, workspaceStarted: true, sqlCounter: session.sqlCounter, draggedTabId: null,
        ...(sameWorkspace ? {} : {
          workspaceRevision: current.workspaceRevision + 1, gridDrafts: {}, unsavedStructureTabs: {}, treeRefresh: {},
        }),
        screen: activeProfileId || !session.connections.length ? 'workspace' : 'connections',
        workspaceBusy: false,
      });
      get().flushWorkspace();
      if (workspaceUnavailable.length) get().toast('error', `${workspaceUnavailable.length} workspace connection(s) could not be opened. See Workspaces to retry.`);
      return true;
    } finally {
      if (get().workspaceBusy) set({ workspaceBusy: false });
    }
  },
  async newWorkspace(name) {
    const trimmed = name.trim();
    if (!trimmed || get().workspaceBusy || get().discardPrompt) return false;
    const id = uid();
    // Register the name before opening so the completed transition can persist it as the latest workspace.
    const current = get();
    const saved = [...current.workspaceLibrary.saved, { id, name: trimmed, session: EMPTY_WORKSPACE }];
    if (!saveWorkspaceLibrary({ ...current.workspaceLibrary, saved })) return false;
    if (await get().openWorkspace({ id, session: EMPTY_WORKSPACE })) return true;
    const library = get().workspaceLibrary;
    saveWorkspaceLibrary({ ...library, saved: library.saved.filter((workspace) => workspace.id !== id) });
    return false;
  },
  saveWorkspaceAs(name) {
    const state = get();
    const trimmed = name.trim();
    if (!trimmed || state.workspaceBusy) return false;
    const id = uid();
    const session = captureWorkspace(state);
    const library = state.workspaceStarted ? workspaceRecord(state, session) : state.workspaceLibrary;
    const saved = [...library.saved, { id, name: trimmed, session }];
    if (!saveWorkspaceLibrary({ ...library, saved, last: { id, session } })) return false;
    set({ workspaceId: id, workspaceStarted: true });
    state.toast('ok', 'Workspace copy saved.');
    return true;
  },
  renameWorkspace(id, name) {
    const state = get();
    const trimmed = name.trim();
    const { workspaceLibrary } = state;
    if (state.workspaceBusy || !trimmed || !workspaceLibrary.saved.some((workspace) => workspace.id === id)) return false;
    const saved = workspaceLibrary.saved.map((workspace) => workspace.id === id ? { ...workspace, name: trimmed } : workspace);
    return saveWorkspaceLibrary({ ...workspaceLibrary, saved });
  },
  duplicateWorkspace(id) {
    const state = get();
    const library = state.workspaceLibrary;
    const source = library.saved.find((workspace) => workspace.id === id);
    if (state.workspaceBusy || !source) return false;
    const usedNames = new Set(library.saved.map(({ name }) => name.toLowerCase()));
    let suffix = ' (copy)';
    let name = source.name.slice(0, 100 - suffix.length) + suffix;
    for (let number = 2; usedNames.has(name.toLowerCase()); number++) {
      suffix = ` (copy ${number})`;
      name = source.name.slice(0, 100 - suffix.length) + suffix;
    }
    const session = state.workspaceId === id ? captureWorkspace(state) : source.session;
    const saved = [...library.saved, { id: uid(), name, session }];
    if (!saveWorkspaceLibrary({ ...library, saved })) return false;
    state.toast('ok', `Created “${name}”.`);
    return true;
  },
  async deleteWorkspace(id) {
    const state = get();
    if (state.workspaceBusy || state.discardPrompt || !state.workspaceLibrary.saved.some((workspace) => workspace.id === id)) return false;
    if (state.workspaceId === id && !await state.openWorkspace({ id: null, session: state.workspaceLibrary.defaultSession })) return false;

    const { workspaceLibrary, toast } = get();
    const saved = workspaceLibrary.saved.filter((workspace) => workspace.id !== id);
    const startupChanged = workspaceLibrary.startupId === id;
    const startup = startupChanged && workspaceLibrary.startup === 'specific' ? 'fresh' : workspaceLibrary.startup;
    const last = workspaceLibrary.last?.id === id ? null : workspaceLibrary.last;
    if (!saveWorkspaceLibrary({ ...workspaceLibrary, saved, startup, startupId: startupChanged ? null : workspaceLibrary.startupId, last })) return false;
    toast('ok', 'Workspace deleted.');
    return true;
  },
  flushWorkspace() {
    clearTimeout(workspaceSaveTimer);
    const state = get();
    if (state.workspaceBusy) return;
    const session = captureWorkspace(state);
    // Visiting Connections at startup must leave the previous session available for manual restore.
    if (!state.workspaceStarted) return;
    saveWorkspaceLibrary(workspaceRecord(state, session), true);
  },
  setWorkspaceStartup(startup, startupId) {
    const { workspaceLibrary } = get();
    saveWorkspaceLibrary({ ...workspaceLibrary, startup, startupId: startupId ?? workspaceLibrary.startupId });
  },
  setWorkspaceOperation(id, running) {
    const workspaceOperations = { ...get().workspaceOperations };
    if (running) workspaceOperations[id] = true;
    else delete workspaceOperations[id];
    set({ workspaceOperations });
  },
  aiSidebarOpen: false,
  setAiSidebarOpen(open) { set({ aiSidebarOpen: open }); },
  toggleAiSidebar() {
    set((state) => ({
      aiSidebarOpen: state.screen !== 'workspace' || !state.aiSidebarOpen,
      screen: 'workspace',
    }));
  },
  setSqlDraft(id, changes) {
    const { tabs } = get();
    if (!tabs.some((tab) => tab.id === id && tab.kind === 'sql')) return;
    set({ tabs: tabs.map((tab) => tab.id === id && tab.kind === 'sql' ? { ...tab, ...changes } : tab) });
  },
  moveSqlTab(id, profileId) {
    const state = get();
    const connection = state.connections[profileId];
    const moving = state.tabs.find((tab) => tab.id === id);
    if (state.workspaceBusy || moving?.kind !== 'sql' || moving.profileId === profileId || connection?.status !== 'connected') return;
    const tabs = state.tabs.map((tab) => tab.id === id ? { ...moving, profileId, context: connection.defaultContext } : tab);
    const next = { ...state, tabs };
    if (tabScopeKey(state.connectionTabGroups, moving.profileId) === tabScopeKey(state.connectionTabGroups, profileId)) {
      set({ tabs });
      get().activateTab(id);
      return;
    }
    const remaining = tabsForConnection(next);
    const nextId = state.activeTabId === id ? remaining.at(-1)?.id ?? null : state.activeTabId;
    const previous = { ...next, activeTabId: nextId, ...remainingPanes(state, remaining, nextId) };
    set({
      ...selectConnection(previous, profileId),
      tabs,
      tabGroups: withoutTabs(state.tabGroups, [id]),
    });
    get().activateTab(id);
  },
  draggedTabId: null,
  draggedTabWidth: 180,
  setDraggedTabId: (draggedTabId, width) => set({ draggedTabId, ...(width ? { draggedTabWidth: width } : {}) }),
  sidebarWidth: loadSidebarWidth(),
  setSidebarWidth(width) {
    if (!Number.isFinite(width)) return;
    const sidebarWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(480, width));
    try { localStorage.setItem('earthql.sidebarWidth', String(sidebarWidth)); } catch { /* Storage may be unavailable. */ }
    set({ sidebarWidth });
  },
  favoritesHeight: loadFavoritesHeight(),
  setFavoritesHeight(height) {
    if (!Number.isFinite(height) || height < 64) return;
    try {
      localStorage.setItem('earthql.favoritesHeight', String(height));
    } catch {
      get().toast('error', 'Bookmarks height could not be saved.');
      return;
    }
    set({ favoritesHeight: height });
  },
  bookmarksExpanded: loadBookmarksExpanded(),
  setBookmarksExpanded(profileId, expanded) {
    const next = { ...get().bookmarksExpanded, [profileId]: expanded };
    try {
      localStorage.setItem('earthql.bookmarksExpanded', JSON.stringify(next));
    } catch {
      get().toast('error', 'Bookmarks visibility could not be saved.');
      return;
    }
    set({ bookmarksExpanded: next });
  },
  sidebarSection: 'items',
  setSidebarSection: (sidebarSection) => set({ sidebarSection }),
  profiles: [],
  connections: {},
  sidebarConnectionOrder: loadSidebarConnectionOrder(),
  tableGroups: loadTableGroups(),
  saveTableGroups(groups) {
    try {
      localStorage.setItem('earthql.tableGroups', JSON.stringify(groups));
    } catch {
      get().toast('error', 'Sidebar table groups could not be saved.');
      return false;
    }
    set({ tableGroups: groups });
    return true;
  },
  moveConnection(sourceIds, targetId, zone, outsideGroup) {
    const current = get();
    if (current.workspaceBusy) return;
    const result = moveConnectionInLayout(sidebarOrderForMove(current), current.connectionTabGroups,
      Object.keys(current.connections), sourceIds, targetId, zone, uid, outsideGroup);
    if (!result) return;
    saveSidebarConnectionOrder(current, result.order);
    set({
      sidebarConnectionOrder: result.order,
      ...(result.groups === current.connectionTabGroups ? {} : changeConnectionTabGroups(current, result.groups)),
    });
  },
  groupSelectedConnections(sessionIds) {
    const state = get();
    if (state.workspaceBusy) return;
    const result = groupConnectionsInLayout(sidebarOrderForMove(state), state.connectionTabGroups,
      Object.keys(state.connections), sessionIds, uid);
    if (!result) return;
    saveSidebarConnectionOrder(state, result.order);
    set({ ...changeConnectionTabGroups(state, result.groups), sidebarConnectionOrder: result.order });
  },
  moveConnectionGroup(groupId, targetId, after) {
    const state = get();
    if (state.workspaceBusy || !Object.hasOwn(state.connections, targetId)) return;
    const order = moveConnectionBlock(sidebarOrderForMove(state), state.connectionTabGroups, groupId, targetId, after);
    if (!order) return;
    saveSidebarConnectionOrder(state, order);
    set({ sidebarConnectionOrder: order });
  },
  separateConnection(id) {
    const state = get();
    if (state.workspaceBusy) return;
    const groups = separateConnections(state.connectionTabGroups, [id]);
    if (groups === state.connectionTabGroups) return;
    const order = [...new Set([...state.sidebarConnectionOrder, ...Object.keys(state.connections)])];
    set({
      ...changeConnectionTabGroups(state, groups),
      sidebarConnectionOrder: connectionBlocks(order, state.connectionTabGroups).flatMap(({ ids }) => ids),
    });
  },
  ungroupConnections(groupId) {
    const state = get();
    const group = state.connectionTabGroups.find(({ id }) => id === groupId);
    if (state.workspaceBusy || !group) return;
    const order = connectionBlocks(sidebarOrderForMove(state), state.connectionTabGroups).flatMap(({ ids }) => ids);
    saveSidebarConnectionOrder(state, order);
    set({
      ...changeConnectionTabGroups(state, state.connectionTabGroups.filter(({ id }) => id !== groupId)),
      sidebarConnectionOrder: order,
    });
  },
  addOtherOpenConnectionsToGroup(groupId) {
    const state = get();
    if (state.workspaceBusy) return;
    const openIds = connectionBlocks(orderedConnectionIds(state.connections, state.sidebarConnectionOrder), state.connectionTabGroups)
      .flatMap(({ ids }) => ids);
    const groups = addConnectionsToGroup(state.connectionTabGroups, groupId, openIds);
    if (groups === state.connectionTabGroups) return;
    const order = connectionBlocks(sidebarOrderForMove(state), groups).flatMap(({ ids }) => ids);
    saveSidebarConnectionOrder(state, order);
    set({ ...changeConnectionTabGroups(state, groups), sidebarConnectionOrder: order });
  },
  connecting: {},
  connectErrors: {},
  activeProfileId: null,
  screen: 'connections',
  tabs: [],
  activeTabId: null,
  closedTabs: [],
  reopenClosedTab() {
    const s = get();
    const last = tabsInScope(s, s.closedTabs).at(-1);
    if (!last) return;
    const id = uid();
    const tab = { ...last, id, refreshVersion: undefined } as Tab;
    set({ closedTabs: s.closedTabs.filter((tab) => tab.id !== last.id) });
    get().openTab(tab);
  },
  splitPane: null,
  focusedPane: 'main',
  focusPane(pane) {
    const s = get();
    const selected = pane === 'split' ? s.splitPane?.tabId : s.splitPane?.mainTabId ?? (s.splitPane ? null : s.activeTabId);
    set({ focusedPane: s.splitPane ? pane : 'main' });
    if (selected) get().activateTab(selected);
    else set({ activeTabId: null });
  },
  openSplit(tabId, side) {
    const s = get();
    if (!tabsForConnection(s).some((tab) => tab.id === tabId)) return;
    const tabIds = [...new Set([...(s.splitPane?.tabIds ?? []), tabId])];
    const mainTabs = tabsForConnection(s).filter((tab) => !tabIds.includes(tab.id));
    const mainTabId = mainTabs.find((tab) => tab.id === (s.splitPane?.mainTabId ?? s.activeTabId))?.id ?? mainTabs.at(-1)?.id ?? null;
    set({ splitPane: { tabId, tabIds, mainTabId, side }, focusedPane: 'split' });
    get().activateTab(tabId);
  },
  moveTabToPane(tabId, pane) {
    const s = get();
    if (!s.splitPane || !tabsForConnection(s).some((tab) => tab.id === tabId)) return;
    if (pane === 'split') return get().openSplit(tabId, s.splitPane.side);
    const tabIds = s.splitPane.tabIds.filter((id) => id !== tabId);
    set({ splitPane: tabIds.length ? { ...s.splitPane, tabIds, tabId: tabIds.includes(s.splitPane.tabId) ? s.splitPane.tabId : tabIds.at(-1)!, mainTabId: tabId } : null });
    get().activateTab(tabId);
  },
  closeSplit() {
    const { activeTabId, splitPane } = get();
    set({ splitPane: null, focusedPane: 'main', activeTabId: activeTabId ?? splitPane?.tabId ?? null });
  },
  tabGroups: [],
  gridDrafts: {},
  unsavedStructureTabs: {},
  treeRefresh: {},
  tableFavorites: loadTableFavorites(),
  setTableFavorites(profileId, nodes, favorite) {
    get().saveTableFavorites(updateTableFavorites(get().tableFavorites, profileId, nodes, favorite));
  },
  saveTableFavorites(next) {
    try {
      localStorage.setItem('earthql.tableFavorites', JSON.stringify(next));
    } catch {
      get().toast('error', 'Table bookmarks could not be saved.');
      return false;
    }
    set({ tableFavorites: next });
    return true;
  },
  pinnedTables: loadPinnedTables(),
  setTablePinned(profileId, nodes, pinned) {
    const keys = nodes.map((node) => pinnedTableKey(profileId, node));
    set((s) => {
      const next = pinned
        ? [...new Set([...s.pinnedTables, ...keys])]
        : s.pinnedTables.filter((key) => !keys.includes(key));
      try {
        localStorage.setItem('earthql.pinnedTables', JSON.stringify(next));
      } catch {
        get().toast('error', 'Pinned tables could not be saved.');
      }
      return { pinnedTables: next };
    });
  },
  toasts: [],
  notifications: [],
  addNotification(category, text) {
    const entry = { id: uid(), category, text, timestamp: Date.now(), read: false };
    set((state) => ({ notifications: [entry, ...state.notifications].slice(0, 100) }));
  },
  updateNotification(id, changes) {
    set((state) => ({ notifications: state.notifications.map((entry) => entry.id === id ? { ...entry, ...changes } : entry) }));
  },
  markNotificationsRead() {
    set((state) => ({ notifications: state.notifications.map((entry) => ({ ...entry, read: true })) }));
  },
  sqlCounter: 0,
  sqlRunDefault: loadSqlRunDefault(),
  setSqlRunDefault(mode) {
    try {
      localStorage.setItem('earthql.sqlRunDefault', mode);
    } catch {
      get().toast('error', 'Default run action could not be saved.');
    }
    set({ sqlRunDefault: mode });
  },
  defaultRowLimit: loadDefaultRowLimit(),
  setDefaultRowLimit(limit) {
    try {
      localStorage.setItem('earthql.defaultRowLimit', String(limit));
    } catch {
      get().toast('error', 'Default row limit could not be saved.');
    }
    set({ defaultRowLimit: limit });
  },
  beautifyUppercase: loadBeautifyUppercase(),
  setBeautifyUppercase(uppercase) {
    try {
      localStorage.setItem('earthql.beautifyUppercase', String(uppercase));
    } catch {
      get().toast('error', 'Preference could not be saved.');
    }
    set({ beautifyUppercase: uppercase });
  },
  exportInBackground: loadExportInBackground(),
  setExportInBackground(background) {
    try {
      localStorage.setItem('earthql.exportInBackground', String(background));
    } catch {
      get().toast('error', 'Preference could not be saved.');
    }
    set({ exportInBackground: background });
  },
  exportSuccessDialog: loadExportSuccessDialog(),
  setExportSuccessDialog(show) {
    try {
      localStorage.setItem('earthql.exportSuccessDialog', String(show));
    } catch {
      get().toast('error', 'Preference could not be saved.');
    }
    set({ exportSuccessDialog: show });
  },
  keybindings: loadKeybindings(),
  setKeybinding(id, accelerator) {
    get().setKeybindings({ [id]: accelerator });
  },
  setKeybindings(changes) {
    commitKeybindings(sanitizeOverrides({ ...get().keybindings, ...changes }));
  },
  resetKeybinding(id) {
    const next = { ...get().keybindings };
    delete next[id];
    commitKeybindings(next);
  },
  resetAllKeybindings() {
    commitKeybindings({});
  },
  saveKeybindings(overrides) {
    return commitKeybindings(sanitizeOverrides(overrides));
  },
  theme: initialTheme,
  autoThemes: initialAutoThemes,
  setAutoTheme(mode, theme) {
    if (!THEME_OPTIONS.some((option) => option.id === theme && option.group === mode)) return;
    const autoThemes = { ...get().autoThemes, [mode]: theme };
    try { localStorage.setItem('earthql.autoThemes', JSON.stringify(autoThemes)); }
    catch { get().toast('error', 'Auto theme preferences could not be saved.'); }
    applyTheme(get().theme, autoThemes);
    set({ autoThemes });
  },
  setTheme(theme) {
    try {
      localStorage.setItem('earthql.theme', theme);
    } catch {
      get().toast('error', 'Theme could not be saved.');
    }
    applyTheme(theme, get().autoThemes);
    set({ theme });
  },
  appFont: initialAppFont,
  setAppFont(appFont) {
    try {
      localStorage.setItem(APP_FONT_KEY, JSON.stringify(appFont));
    } catch {
      get().toast('error', { id: 'settings.font.saveError' });
    }
    applyAppFont(appFont);
    set({ appFont });
  },
  uiStyle: initialUiStyle,
  setUiStyle(style) {
    try {
      localStorage.setItem('earthql.uiStyle', style);
    } catch {
      get().toast('error', 'UI style could not be saved.');
    }
    applyUiStyle(style);
    set({ uiStyle: style });
  },
  discardPrompt: null,
  confirmDiscard() {
    if (get().discardPrompt) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => set({ discardPrompt: { resolve } }));
  },
  resolveDiscard(discard) {
    const prompt = get().discardPrompt;
    set({ discardPrompt: null });
    prompt?.resolve(discard);
  },

  backupVersion: 0,
  gridHistoryVersion: 0,
  async loadProfiles() {
    const profiles = await api.profiles.list();
    let order: string[] = [];
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('earthql.connectionOrder') ?? '[]');
      if (Array.isArray(saved)) order = saved.filter((id): id is string => typeof id === 'string');
    } catch { /* Use the default order if storage is unavailable. */ }
    const rank = new Map(order.map((id, index) => [id, index]));
    profiles.sort((a, b) => (rank.get(a.profile.id) ?? order.length) - (rank.get(b.profile.id) ?? order.length));
    set({ profiles });
  },

  moveProfile(sourceId, targetId, after) {
    const profiles = [...get().profiles];
    const sourceIds = new Set(typeof sourceId === 'string' ? [sourceId] : sourceId);
    if (sourceIds.has(targetId) || !profiles.some(({ profile }) => profile.id === targetId)) return;
    const moved = profiles.filter(({ profile }) => sourceIds.has(profile.id));
    if (!moved.length) return;
    const remaining = profiles.filter(({ profile }) => !sourceIds.has(profile.id));
    const target = remaining.findIndex(({ profile }) => profile.id === targetId);
    remaining.splice(target + (after ? 1 : 0), 0, ...moved);
    profiles.splice(0, profiles.length, ...remaining);
    try {
      localStorage.setItem('earthql.connectionOrder', JSON.stringify(profiles.map(({ profile }) => profile.id)));
    } catch {
      get().toast('error', 'Connection order could not be saved.');
    }
    set({ profiles });
  },

  async connect(profileId) {
    const state = get();
    if (state.workspaceBusy || state.connecting[profileId]) return false;
    const attempt = { stopping: false };
    connectionAttempts.set(profileId, attempt);
    set((s) => ({
      screen: 'workspace',
      connecting: { ...s.connecting, [profileId]: true },
      connectErrors: { ...s.connectErrors, [profileId]: undefined },
    }));
    const reconnectStarted = state.connections[profileId] ? performance.now() : undefined;
    try {
      const pending = state.workspaceUnavailable.find(({ sessionId }) => sessionId === profileId);
      const connection = await (state.connections[profileId] ? api.connection.reconnect(profileId) :
        pending?.scope ? api.connection.open(pending.profileId, { sessionId: profileId, scope: pending.scope }) :
        api.connection.open(profileId));
      if (connectionAttempts.get(profileId) !== attempt) return false;
      set((s) => {
        const workspaceUnavailable = s.workspaceUnavailable.filter(({ sessionId }) => sessionId !== profileId);
        return { ...opened({ ...s, workspaceUnavailable }, profileId, connection), workspaceUnavailable, screen: s.screen };
      });
      return true;
    } catch (e) {
      const info = errorInfo(e);
      if (connectionAttempts.get(profileId) === attempt && info.category !== 'cancelled') {
        set((s) => ({ connectErrors: { ...s.connectErrors, [profileId]: info } }));
        if (!state.connections[profileId] && get().screen === 'workspace') {
          get().toast('error', `${connectionName(profileId)}: ${info.message}`);
        }
      }
      return false;
    } finally {
      if (reconnectStarted !== undefined) {
        const remaining = 450 - (performance.now() - reconnectStarted);
        if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      }
      if (connectionAttempts.get(profileId) === attempt) {
        connectionAttempts.delete(profileId);
        set((s) => ({ connecting: { ...s.connecting, [profileId]: false } }));
      }
    }
  },

  async stopConnecting(sessionId) {
    const attempt = connectionAttempts.get(sessionId);
    if (!attempt || attempt.stopping) return;
    attempt.stopping = true;
    try {
      if (await api.connection.cancelOpen(sessionId) && connectionAttempts.get(sessionId) === attempt) {
        connectionAttempts.delete(sessionId);
        set((s) => ({ connecting: { ...s.connecting, [sessionId]: false } }));
      }
    } catch (failure) {
      get().toast('error', errorInfo(failure).message);
    } finally {
      attempt.stopping = false;
    }
  },

  async openSeparate(sessionId, name) {
    const state = get();
    if (state.workspaceBusy || state.connecting[sessionId]) return;
    set({ connecting: { ...state.connecting, [sessionId]: true } });
    try {
      const connection = await api.connection.openSeparate(sessionId, name);
      set((s) => opened(s, connection.sessionId, connection));
    } finally {
      set((s) => ({ connecting: { ...s.connecting, [sessionId]: false } }));
    }
  },

  async disconnect(session) {
    const ids = typeof session === 'string' ? [session] : [...new Set(session)];
    if (!ids.length || get().workspaceBusy || !await canDisconnect(get(), ids) || get().workspaceBusy) return;
    const operation = uid();
    get().setWorkspaceOperation(operation, true);
    try {
      const results = await Promise.allSettled(ids.map((id) => api.connection.close(id)));
      const closed = ids.filter((_, index) => results[index].status === 'fulfilled');
      if (closed.length) set((s) => disconnected(s, closed));
      for (const result of results) {
        if (result.status === 'rejected') get().toast('error', errorInfo(result.reason).message);
      }
    } finally {
      get().setWorkspaceOperation(operation, false);
    }
  },

  async disconnectProfile(profileId) {
    const current = get();
    const ids = Object.keys(current.connections).filter((id) => current.connections[id].profileId === profileId);
    if (current.workspaceBusy || !await canDisconnect(current, ids) || get().workspaceBusy) return false;
    const operation = uid();
    get().setWorkspaceOperation(operation, true);
    try {
      await api.connection.closeProfile(profileId);
      set((s) => disconnected(s, [...Object.keys(s.connections).filter((id) => s.connections[id].profileId === profileId),
        ...s.workspaceUnavailable.filter((item) => item.profileId === profileId).map(({ sessionId }) => sessionId)]));
      return true;
    } finally {
      get().setWorkspaceOperation(operation, false);
    }
  },

  markLost(profileId) {
    set((s) => (s.connections[profileId] ? { connections: { ...s.connections, [profileId]: { ...s.connections[profileId], status: 'lost' } } } : {}));
  },

  setScreen(screen) {
    set({ screen });
  },

  setActiveProfile(id) {
    set((s) => selectConnection(s, id));
  },

  openTab(tab, forceNew = false) {
    if (get().activeProfileId !== tab.profileId) get().setActiveProfile(tab.profileId);
    const s = get();
    // A foreign-key link opens a separate tab so it cannot overwrite another tab's filters or drafts.
    if (!forceNew && tab.kind === 'table' && !tab.initialFilters?.length) {
      const existing = s.tabs.find((t) => t.kind === 'table' && t.profileId === tab.profileId && !t.initialFilters?.length
        && JSON.stringify(t.object) === JSON.stringify(tab.object));
      if (existing) {
        set({
          activeTabId: existing.id,
          activeProfileId: tab.profileId,
          screen: 'workspace',
          tabs: tab.initialView === undefined ? s.tabs : s.tabs.map((current) => current.id === existing.id ? { ...current, initialView: tab.initialView } as Tab : current),
          tabGroups: expandGroupOf(s.tabGroups, existing.id),
        });
        get().activateTab(existing.id);
        return existing.id;
      }
    }
    const preview = tab.kind !== 'sql' && tab.preview !== false;
    const replaced = preview ? s.tabs.find((t) => t.profileId === tab.profileId && t.preview && !s.gridDrafts[t.id] && !s.unsavedStructureTabs[t.id]
      && (s.splitPane?.tabIds.includes(t.id) ?? false) === (s.focusedPane === 'split' && !!s.splitPane)) : undefined;
    const id = tab.id ?? uid();
    const newTab = { ...tab, id, preview } as Tab;
    const tabs = replaced ? s.tabs.map((t) => t.id === replaced.id ? newTab : t) : [...s.tabs, newTab];
    const pane = s.splitPane && replaced ? {
      ...s.splitPane,
      tabIds: s.splitPane.tabIds.map((tabId) => tabId === replaced.id ? id : tabId),
    } : s.splitPane;
    const splitPane = pane ? s.focusedPane === 'split'
      ? { ...pane, tabIds: pane.tabIds.includes(id) ? pane.tabIds : [...pane.tabIds, id], tabId: id }
      : { ...pane, mainTabId: id } : null;
    set({ tabs, splitPane, tabGroups: replaced ? withoutTabs(s.tabGroups, [replaced.id]) : s.tabGroups,
      activeTabId: id, activeProfileId: tab.profileId, screen: 'workspace' });
    return id;
  },

  keepTab(id) {
    set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id && tab.preview ? { ...tab, preview: false } : tab) }));
  },

  setTableBrowse(id, browse) {
    set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id && tab.kind === 'table' ? { ...tab, browse } : tab) }));
  },

  setCreateDraft(id, draft) {
    set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id && tab.kind === 'create' ? { ...tab, draft } : tab) }));
  },

  setTableView(id, view) {
    set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id && tab.kind === 'table' ? { ...tab, initialView: view } : tab) }));
  },

  closeTab(id) {
    get().closeTabs([id]);
  },

  async closeTabs(ids, keepId) {
    let current = get();
    const closing = new Set(ids);
    let tabs = current.tabs.filter((tab) => !closing.has(tab.id));
    if (tabs.length === current.tabs.length) return;
    const drafts = ids.map((id) => current.gridDrafts[id]).filter(Boolean);
    if (drafts.some((draft) => draft.saving) || ids.some((id) => current.unsavedStructureTabs[id] === 'saving')) return current.toast('info', 'Wait for changes to finish saving.');
    if ((drafts.length || ids.some((id) => current.unsavedStructureTabs[id])) && !await current.confirmDiscard()) return;

    current = get();
    if (ids.some((id) => current.gridDrafts[id]?.saving || current.unsavedStructureTabs[id] === 'saving')) return current.toast('info', 'Wait for the cell changes to finish saving.');
    tabs = current.tabs.filter((tab) => !closing.has(tab.id));
    const activeIndex = current.tabs.findIndex((tab) => tab.id === current.activeTabId);
    const visible = tabsInScope(current, tabs);
    const nearby = [...visible].sort((a, b) => Math.abs(current.tabs.indexOf(a) - activeIndex) - Math.abs(current.tabs.indexOf(b) - activeIndex));
    const active = visible.find((tab) => tab.id === (keepId ?? current.activeTabId)) ?? (activeIndex >= 0 ? nearby[0] : undefined);
    const panes = { activeTabId: active?.id ?? null, ...remainingPanes(current, visible, active?.id ?? null) };
    const selected = visible.find(({ id }) => id === panes.activeTabId);
    const tabGroups = withoutTabs(current.tabGroups, ids);
    const closedNow = current.tabs.filter((tab) => closing.has(tab.id));
    set({
      tabs,
      ...panes,
      ...(selected && selected.id !== current.activeTabId ? { activeProfileId: selected.profileId } : {}),
      gridDrafts: Object.fromEntries(Object.entries(current.gridDrafts).filter(([id]) => !closing.has(id))),
      unsavedStructureTabs: Object.fromEntries(Object.entries(current.unsavedStructureTabs).filter(([id]) => !closing.has(id))),
      tabGroups: selected ? expandGroupOf(tabGroups, selected.id) : tabGroups,
      closedTabs: [...current.closedTabs, ...closedNow].slice(-MAX_CLOSED_TABS),
    });
  },

  renameTab(id, title) {
    const customTitle = title.trim();
    if (!customTitle) return;
    set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id ? { ...tab, customTitle, preview: false } : tab) }));
  },

  async refreshTab(id, preserveDrafts = false) {
    const current = get();
    if (current.gridDrafts[id]?.saving || current.unsavedStructureTabs[id] === 'saving') return current.toast('info', 'Wait for the cell changes to finish saving.');
    if (!preserveDrafts && (current.gridDrafts[id] || current.unsavedStructureTabs[id]) && !await current.confirmDiscard()) return;
    if (get().gridDrafts[id]?.saving || get().unsavedStructureTabs[id] === 'saving' || !get().tabs.some((tab) => tab.id === id)) return;
    set((state) => {
      const gridDrafts = { ...state.gridDrafts };
      const unsavedStructureTabs = { ...state.unsavedStructureTabs };
      if (!preserveDrafts) {
        delete gridDrafts[id];
        delete unsavedStructureTabs[id];
      }
      return { gridDrafts, unsavedStructureTabs,
        tabs: state.tabs.map((tab) => tab.id === id ? { ...tab, refreshVersion: (tab.refreshVersion ?? 0) + 1 } : tab) };
    });
  },

  activateTab(id) {
    const t = get().tabs.find((x) => x.id === id);
    if (!t) return;
    if (t.profileId !== get().activeProfileId) get().setActiveProfile(t.profileId);
    set((s) => ({ activeTabId: id, activeProfileId: t.profileId, tabGroups: expandGroupOf(s.tabGroups, id),
      focusedPane: s.splitPane?.tabIds.includes(id) ? 'split' : 'main',
      splitPane: s.splitPane ? s.splitPane.tabIds.includes(id) ? { ...s.splitPane, tabId: id } : { ...s.splitPane, mainTabId: id } : null,
    }));
  },

  moveTab(sourceId, targetId, after) {
    const tabs = [...get().tabs];
    const sourceIds = new Set(typeof sourceId === 'string' ? [sourceId] : sourceId);
    if (sourceIds.has(targetId) || !tabs.some((tab) => tab.id === targetId)) return;
    const moved = tabs.filter((tab) => sourceIds.has(tab.id));
    if (!moved.length) return;
    const remaining = tabs.filter((tab) => !sourceIds.has(tab.id));
    const target = remaining.findIndex((tab) => tab.id === targetId);
    remaining.splice(target + (after ? 1 : 0), 0, ...moved);
    set({ tabs: remaining });
  },

  moveTabsToGroup(ids, groupId) {
    const tabGroups = assignTabGroup(get().tabGroups, ids, groupId);
    set({ tabGroups });
    if (groupId === null) return;
    const group = tabGroups.find((g) => g.id === groupId);
    const lastOther = group?.tabIds.filter((id) => !ids.includes(id)).at(-1);
    if (lastOther) get().moveTab(ids, lastOther, true);
  },

  createTabGroup(name, tabIds, color) {
    const id = uid();
    set((s) => ({ tabGroups: [...s.tabGroups, { id, name, color, tabIds: [], collapsed: false }] }));
    get().moveTabsToGroup(tabIds, id);
    return id;
  },

  renameTabGroup(id, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    set((s) => ({ tabGroups: s.tabGroups.map((g) => g.id === id ? { ...g, name: trimmed } : g) }));
  },

  setTabGroupColor(id, color) {
    set((s) => ({ tabGroups: s.tabGroups.map((g) => g.id === id ? { ...g, color } : g) }));
  },

  toggleTabGroupCollapsed(id) {
    set((s) => ({ tabGroups: s.tabGroups.map((g) => g.id === id ? { ...g, collapsed: !g.collapsed } : g) }));
  },

  removeTabGroup(id) {
    set((s) => ({ tabGroups: s.tabGroups.filter((g) => g.id !== id) }));
  },

  setGridDraft(id, draft) {
    set((s) => {
      if (!s.tabs.some((t) => t.id === id)) return {};
      const gridDrafts = { ...s.gridDrafts };
      if (draft) gridDrafts[id] = draft;
      else delete gridDrafts[id];
      return { gridDrafts, tabs: draft ? s.tabs.map((tab) => tab.id === id ? { ...tab, preview: false } : tab) : s.tabs };
    });
  },

  newSqlTab(profileId, sql = '', context, options) {
    const n = get().sqlCounter + 1;
    set({ sqlCounter: n });
    const conn = get().connections[profileId];
    return get().openTab({
      kind: 'sql',
      profileId,
      title: (typeof options === 'string' ? options : options?.title) ?? `Query ${n}`,
      aiOpen: typeof options === 'object' ? options.openAi : undefined,
      initialSql: sql,
      rowLimit: get().defaultRowLimit,
      context: context ?? conn?.defaultContext ?? {},
    });
  },

  refreshTree(profileId, container) {
    const k = containerKey(profileId, container);
    set((s) => ({ treeRefresh: { ...s.treeRefresh, [k]: (s.treeRefresh[k] ?? 0) + 1 } }));
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((toast) => toast.id !== id) }));
  },

  toast(kind, text, category) {
    if (category) get().addNotification(category, text);
    const id = uid();
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 4000);
  },
}));

useApp.subscribe((state, previous) => {
  if (state.workspaceBusy) return;
  if (state.tabs === previous.tabs && state.connections === previous.connections && state.activeProfileId === previous.activeProfileId &&
    state.activeTabId === previous.activeTabId && state.splitPane === previous.splitPane && state.focusedPane === previous.focusedPane &&
    state.tabGroups === previous.tabGroups && state.closedTabs === previous.closedTabs &&
    state.sidebarConnectionOrder === previous.sidebarConnectionOrder && state.connectionTabGroups === previous.connectionTabGroups) return;
  clearTimeout(workspaceSaveTimer);
  if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') workspaceSaveTimer = setTimeout(() => useApp.getState().flushWorkspace(), 300);
});

appearance?.addEventListener('change', () => {
  const { theme, autoThemes } = useApp.getState();
  if (theme === 'system') applyTheme(theme, autoThemes);
});

export function profileOf(profileId: string): ProfileSummary | undefined {
  const { connections, profiles } = useApp.getState();
  const savedId = connections[profileId]?.profileId ?? profileId;
  return profiles.find((p) => p.profile.id === savedId);
}

export function connectionName(sessionId: string): string {
  const name = profileOf(sessionId)?.profile.name || 'Unnamed connection';
  const scope = useApp.getState().connections[sessionId]?.scope;
  return scope ? `${name} · ${scope.name}` : name;
}

/** Call when an API error happens on a live connection: network errors flag the connection as lost. */
export function noteError(profileId: string, e: ErrorInfo): void {
  if (e.category === 'network' || e.code === 'NOT_CONNECTED') useApp.getState().markLost(profileId);
}
