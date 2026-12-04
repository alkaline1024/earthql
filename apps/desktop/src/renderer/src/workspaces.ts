import type { ConnectionScope } from '../../shared/api';
import type { PaneId, SplitPane, Tab } from './store';
import { parseConnectionTabGroups, type ConnectionTabGroup } from './connection-tab-groups';
import type { TabGroup } from './tab-groups';

export interface WorkspaceConnection {
  sessionId: string;
  profileId: string;
  scope?: ConnectionScope;
}

export interface ConnectionTabs {
  activeTabId: string | null;
  splitPane: SplitPane | null;
  focusedPane: PaneId;
}

export interface WorkspaceSession {
  connections: WorkspaceConnection[];
  activeProfileId: string | null;
  tabs: Tab[];
  tabGroups: TabGroup[];
  closedTabs: Tab[];
  sidebarConnectionOrder?: string[];
  connectionTabGroups?: ConnectionTabGroup[];
  connectionTabs: Record<string, ConnectionTabs>;
  sqlCounter: number;
}

export interface LastWorkspace {
  id: string | null;
  session: WorkspaceSession;
}

export interface SavedWorkspace {
  id: string;
  name: string;
  session: WorkspaceSession;
}

export type WorkspaceStartup = 'fresh' | 'last' | 'specific';

export interface WorkspaceLibrary {
  version: 1;
  saved: SavedWorkspace[];
  defaultSession: WorkspaceSession;
  last: LastWorkspace | null;
  startup: WorkspaceStartup;
  startupId: string | null;
}

export const DEFAULT_WORKSPACE_NAME = 'Default Workspace';

export const EMPTY_CONNECTION_TABS: ConnectionTabs = { activeTabId: null, splitPane: null, focusedPane: 'main' };
export const EMPTY_WORKSPACE: WorkspaceSession = {
  connections: [], activeProfileId: null, tabs: [], tabGroups: [], closedTabs: [], connectionTabs: {}, sqlCounter: 0,
};

const STORAGE_KEY = 'earthql.workspaces';

function isSession(value: unknown): value is WorkspaceSession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Partial<WorkspaceSession>;
  return Array.isArray(session.connections) && session.connections.every((item) =>
    typeof item?.sessionId === 'string' && typeof item.profileId === 'string') &&
    Array.isArray(session.tabs) && Array.isArray(session.closedTabs) && Array.isArray(session.tabGroups) &&
    !!session.connectionTabs && typeof session.connectionTabs === 'object' && Number.isSafeInteger(session.sqlCounter);
}

function normalizeSession(session: WorkspaceSession): WorkspaceSession {
  const { connectionTabGroups, sidebarConnectionOrder } = session;
  return {
    ...session,
    ...(connectionTabGroups === undefined ? {} : { connectionTabGroups: parseConnectionTabGroups(connectionTabGroups) }),
    ...(sidebarConnectionOrder === undefined ? {} : {
      sidebarConnectionOrder: Array.isArray(sidebarConnectionOrder)
        ? [...new Set(sidebarConnectionOrder.filter((id) => typeof id === 'string'))] : undefined,
    }),
  };
}

export function loadWorkspaces(): WorkspaceLibrary {
  const defaults: WorkspaceLibrary = { version: 1, saved: [], defaultSession: EMPTY_WORKSPACE, last: null, startup: 'fresh', startupId: null };
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (data?.version !== 1) return defaults;
    const saved = Array.isArray(data.saved) ? data.saved.filter((entry: SavedWorkspace) =>
      typeof entry?.id === 'string' && typeof entry.name === 'string' && isSession(entry.session)) : [];
    const last = (data.last?.id === null || saved.some(({ id }: SavedWorkspace) => id === data.last?.id)) &&
      isSession(data.last.session) ? data.last as LastWorkspace : null;
    const savedWithGroups = saved.map((workspace: SavedWorkspace) => ({ ...workspace, session: normalizeSession(workspace.session) }));
    const startup = data.startup === 'last' || data.startup === 'specific' ? data.startup : defaults.startup;
    // Older libraries stored the unnamed workspace only when it was the latest session.
    const defaultSession = isSession(data.defaultSession) ? data.defaultSession : last?.id === null ? last.session : EMPTY_WORKSPACE;
    return { version: 1, saved: savedWithGroups, defaultSession: normalizeSession(defaultSession),
      last: last ? { ...last, session: normalizeSession(last.session) } : null, startup, startupId: typeof data.startupId === 'string' ? data.startupId : null };
  } catch { /* The session library is unavailable. */ }
  return defaults;
}

export function writeWorkspaces(library: WorkspaceLibrary) {
  // The latest snapshot already contains the default session when Default Workspace is active.
  const record = library.last?.id === null ? { ...library, defaultSession: undefined } : library;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
}

export function startupWorkspace({ startup, startupId, last, saved }: WorkspaceLibrary): LastWorkspace | null {
  if (startup === 'last') return last;
  if (startup !== 'specific') return null;
  const workspace = saved.find(({ id }) => id === startupId);
  return workspace ? { id: workspace.id, session: workspace.session } : null;
}
