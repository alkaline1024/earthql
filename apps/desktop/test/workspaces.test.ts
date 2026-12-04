import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenConnection } from '../src/shared/api';
import { EMPTY_WORKSPACE, loadWorkspaces, startupWorkspace } from '../src/renderer/src/workspaces';

let useApp: typeof import('../src/renderer/src/store').useApp;
let tabsForConnection: typeof import('../src/renderer/src/store').tabsForConnection;
const disk = new Map<string, string>();
const invoke = vi.fn();
const scopedId = '91df70b6-4b39-4db1-a6c3-5ca415a6cf8b';
const scope = { kind: 'catalog', name: 'reports' } as const;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  disk.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  });
  vi.stubGlobal('window', { earthqlBridge: { platform: 'darwin', invoke } });
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string, profileId: string, scoped?: { sessionId: string; scope: OpenConnection['scope'] }) => {
    if (channel === 'connection:close') return { ok: true };
    if (channel !== 'connection:open') throw Error(`Unexpected database operation ${channel}`);
    return {
      ok: true,
      value: { sessionId: scoped?.sessionId ?? profileId, profileId, scope: scoped?.scope, defaultContext: {} },
    };
  });
  ({ useApp, tabsForConnection } = await import('../src/renderer/src/store'));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('workspace sessions', () => {
  it('switches each connection’s active tab and split layout independently', async () => {
    await useApp.getState().connect('first');
    const a = useApp.getState().newSqlTab('first', 'select 1');
    const b = useApp.getState().newSqlTab('first', 'select 2');
    useApp.getState().openSplit(b, 'left');
    await useApp.getState().connect('second');
    const c = useApp.getState().newSqlTab('second', 'select 3');
    expect(tabsForConnection(useApp.getState()).map(({ id }) => id)).toEqual([c]);
    expect(useApp.getState().splitPane).toBeNull();

    useApp.getState().setActiveProfile('first');
    expect(tabsForConnection(useApp.getState()).map(({ id }) => id)).toEqual([a, b]);
    expect(useApp.getState()).toMatchObject({ activeTabId: b, focusedPane: 'split', splitPane: { mainTabId: a, side: 'left' } });

    await useApp.getState().closeTabs([a, b]);
    useApp.getState().setActiveProfile('second');
    expect(useApp.getState().activeTabId).toBe(c);
    useApp.getState().reopenClosedTab();
    expect(tabsForConnection(useApp.getState()).map(({ id }) => id)).toEqual([c]);
  });

  it('keeps named workspaces separate even when they use the same profile', async () => {
    await useApp.getState().newWorkspace('Analytics');
    await useApp.getState().connect('shared');
    const a = useApp.getState().newSqlTab('shared');
    useApp.getState().setSqlDraft(a, { initialSql: 'select 42', context: { schema: 'reports' }, rowLimit: 500 });
    useApp.getState().createTabGroup('Reports', [a], 'blue');
    await useApp.getState().newWorkspace('Operations');
    expect(useApp.getState().tabs).toEqual([]);
    await useApp.getState().connect('shared');
    const b = useApp.getState().newSqlTab('shared', 'select 9');
    useApp.getState().flushWorkspace();

    const stored = loadWorkspaces();
    const first = stored.saved.find(({ name }) => name === 'Analytics')!;
    const second = stored.saved.find(({ name }) => name === 'Operations')!;
    expect(first.session.tabs).toEqual([expect.objectContaining({ id: a, initialSql: 'select 42', context: { schema: 'reports' }, rowLimit: 500 })]);
    expect(second.session.tabs).toEqual([expect.objectContaining({ id: b, initialSql: 'select 9' })]);
    expect(stored.last?.id).toBe(second.id);
    expect(await useApp.getState().openWorkspace(first)).toBe(true);
    expect(useApp.getState()).toMatchObject({ activeTabId: a, tabGroups: [expect.objectContaining({ name: 'Reports', tabIds: [a] })] });
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['connection:open', 'connection:close', 'connection:open', 'connection:close', 'connection:open']);
  });

  it('returns to Default Workspace after switching and after restarting with a named latest workspace', async () => {
    const openDefault = () => useApp.getState().openWorkspace({ id: null, session: loadWorkspaces().defaultSession });
    await openDefault();
    await useApp.getState().connect('shared');
    const first = useApp.getState().newSqlTab('shared', 'select 10');
    const second = useApp.getState().newSqlTab('shared', 'select 20');
    useApp.getState().openSplit(second, 'right');

    await useApp.getState().newWorkspace('Analytics');
    const analytics = useApp.getState().workspaceId!;
    await useApp.getState().connect('shared');
    const named = useApp.getState().newSqlTab('shared', 'select 99');
    useApp.getState().flushWorkspace();
    expect(loadWorkspaces().last?.id).toBe(analytics);
    expect(loadWorkspaces().defaultSession.tabs.map(({ id }) => id)).toEqual([first, second]);

    await openDefault();
    expect(useApp.getState()).toMatchObject({ workspaceId: null, activeTabId: second, splitPane: { mainTabId: first, side: 'right' } });
    useApp.getState().setSqlDraft(second, { initialSql: 'select 21' });
    await useApp.getState().openWorkspace(loadWorkspaces().saved[0]);
    expect(useApp.getState().activeTabId).toBe(named);

    vi.clearAllTimers();
    vi.resetModules();
    ({ useApp } = await import('../src/renderer/src/store'));
    expect(useApp.getState().workspaceLibrary.last?.id).toBe(analytics);
    expect(useApp.getState().tabs).toEqual([]);
    await openDefault();
    expect(useApp.getState()).toMatchObject({
      workspaceId: null, activeTabId: second, splitPane: { mainTabId: first, side: 'right' },
      tabs: [expect.objectContaining({ id: first, initialSql: 'select 10' }), expect.objectContaining({ id: second, initialSql: 'select 21' })],
    });
  });

  it('leaves the Default Workspace session intact when saving a named copy', async () => {
    await useApp.getState().connect('first');
    const tab = useApp.getState().newSqlTab('first', 'select 10');
    const revision = useApp.getState().workspaceRevision;
    expect(useApp.getState().saveWorkspaceAs('Analytics')).toBe(true);
    expect(useApp.getState().workspaceRevision).toBe(revision);
    useApp.getState().setSqlDraft(tab, { initialSql: 'select 20' });
    useApp.getState().flushWorkspace();
    await useApp.getState().openWorkspace({ id: null, session: loadWorkspaces().defaultSession });
    expect(useApp.getState().workspaceRevision).toBe(revision + 1);
    expect(useApp.getState().tabs[0]).toMatchObject({ id: tab, initialSql: 'select 10' });
    expect(loadWorkspaces().saved[0].session.tabs[0]).toMatchObject({ id: tab, initialSql: 'select 20' });
  });

  it('renames the current workspace without replacing its session or startup selection', async () => {
    await useApp.getState().newWorkspace('Analytics');
    const id = useApp.getState().workspaceId!;
    useApp.getState().setWorkspaceStartup('specific', id);
    await useApp.getState().connect('first');
    const tab = useApp.getState().newSqlTab('first', 'select 10');
    expect(useApp.getState().renameWorkspace(id, '  Reports  ')).toBe(true);
    useApp.getState().flushWorkspace();

    const library = loadWorkspaces();
    expect(library.saved[0]).toMatchObject({ id, name: 'Reports', session: { tabs: [{ id: tab, initialSql: 'select 10' }] } });
    expect(library.last?.id).toBe(id);
    expect(startupWorkspace(library)?.id).toBe(id);
    expect(useApp.getState().activeTabId).toBe(tab);
  });

  it('saves a named copy while keeping the original workspace and startup selection', async () => {
    await useApp.getState().newWorkspace('Analytics');
    const original = useApp.getState().workspaceId!;
    await useApp.getState().connect('first');
    const tab = useApp.getState().newSqlTab('first', 'select 10');
    useApp.getState().setWorkspaceStartup('specific', original);
    expect(useApp.getState().saveWorkspaceAs('Operations')).toBe(true);
    const copy = useApp.getState().workspaceId!;
    expect(copy).not.toBe(original);
    useApp.getState().setSqlDraft(tab, { initialSql: 'select 20' });
    useApp.getState().flushWorkspace();

    const library = loadWorkspaces();
    expect(library.saved).toEqual([
      expect.objectContaining({ id: original, name: 'Analytics', session: expect.objectContaining({
        tabs: [expect.objectContaining({ initialSql: 'select 10' })],
      }) }),
      expect.objectContaining({ id: copy, name: 'Operations', session: expect.objectContaining({
        tabs: [expect.objectContaining({ initialSql: 'select 20' })],
      }) }),
    ]);
    expect(library.last?.id).toBe(copy);
    expect(startupWorkspace(library)?.id).toBe(original);
  });

  it('duplicates the latest active draft under unique names without switching workspaces', async () => {
    await useApp.getState().newWorkspace('Analytics');
    const id = useApp.getState().workspaceId!;
    await useApp.getState().connect('first');
    const tab = useApp.getState().newSqlTab('first', 'select 10');
    useApp.getState().setSqlDraft(tab, { initialSql: 'select 15' });
    expect(useApp.getState().duplicateWorkspace(id)).toBe(true);
    expect(useApp.getState().duplicateWorkspace(id)).toBe(true);
    expect(useApp.getState().workspaceId).toBe(id);
    expect(invoke).toHaveBeenCalledTimes(1);
    useApp.getState().setSqlDraft(tab, { initialSql: 'select 20' });
    useApp.getState().flushWorkspace();

    const library = loadWorkspaces();
    expect(library.saved.map(({ name, session }) => [name, session.tabs[0]])).toEqual([
      ['Analytics', expect.objectContaining({ initialSql: 'select 20' })],
      ['Analytics (copy)', expect.objectContaining({ initialSql: 'select 15' })],
      ['Analytics (copy 2)', expect.objectContaining({ initialSql: 'select 15' })],
    ]);
  });

  it('deletes the current workspace only after pending database changes are discarded', async () => {
    await useApp.getState().connect('first');
    const defaultTab = useApp.getState().newSqlTab('first', 'select 10');
    await useApp.getState().newWorkspace('Analytics');
    const id = useApp.getState().workspaceId!;
    useApp.getState().setWorkspaceStartup('specific', id);
    await useApp.getState().connect('first');
    const tab = useApp.getState().openTab({ profileId: 'first', kind: 'table', object: { name: 'table' }, objectKind: 'table' });
    useApp.getState().setGridDraft(tab, { rows: {}, inserts: [{ id: 'row', values: {} }] });

    const cancelled = useApp.getState().deleteWorkspace(id);
    useApp.getState().resolveDiscard(false);
    expect(await cancelled).toBe(false);
    expect(useApp.getState().gridDrafts[tab]).toBeDefined();
    expect(loadWorkspaces().saved[0].id).toBe(id);

    const confirmed = useApp.getState().deleteWorkspace(id);
    useApp.getState().resolveDiscard(true);
    expect(await confirmed).toBe(true);
    expect(useApp.getState()).toMatchObject({ workspaceId: null, activeTabId: defaultTab, gridDrafts: {} });
    expect(loadWorkspaces()).toMatchObject({ saved: [], startup: 'fresh', startupId: null, last: { id: null } });
    expect(invoke.mock.calls.every(([channel]) => channel === 'connection:open' || channel === 'connection:close')).toBe(true);
  });

  it('clears a removed latest workspace on a fresh launch and keeps Default Workspace', async () => {
    await useApp.getState().connect('first');
    const defaultTab = useApp.getState().newSqlTab('first', 'select 10');
    await useApp.getState().newWorkspace('Remove me');
    const id = useApp.getState().workspaceId!;
    vi.clearAllTimers();
    vi.resetModules();
    ({ useApp } = await import('../src/renderer/src/store'));

    expect(await useApp.getState().deleteWorkspace(id)).toBe(true);
    const library = loadWorkspaces();
    expect(library.saved).toEqual([]);
    expect(library.last).toBeNull();
    expect(library.defaultSession.tabs[0].id).toBe(defaultTab);
  });

  it('migrates the old offer setting to Connections and keeps the previous unnamed workspace', () => {
    const session = { ...EMPTY_WORKSPACE, sqlCounter: 8 };
    disk.set('earthql.workspaces', JSON.stringify({ version: 1, saved: [], last: { id: null, session }, startup: 'prompt' }));
    const library = loadWorkspaces();
    expect(library).toMatchObject({ startup: 'fresh', defaultSession: session, last: { id: null, session } });
    expect(startupWorkspace(library)).toBeNull();
  });

  it('preserves the latest session on a fresh launch and opens it automatically when configured', async () => {
    await useApp.getState().connect('first');
    const id = useApp.getState().newSqlTab('first', 'select 7');
    useApp.getState().setWorkspaceStartup('last');
    useApp.getState().flushWorkspace();
    const previous = loadWorkspaces().last;
    vi.clearAllTimers();
    vi.resetModules();
    ({ useApp } = await import('../src/renderer/src/store'));
    useApp.getState().flushWorkspace();
    expect(loadWorkspaces().last).toEqual(previous);
    expect(useApp.getState().tabs).toEqual([]);
    await useApp.getState().startWorkspace();
    await useApp.getState().startWorkspace();
    expect(useApp.getState()).toMatchObject({ activeProfileId: 'first', activeTabId: id, tabs: [{ id, initialSql: 'select 7' }] });
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['connection:open', 'connection:open']);
  });

  it('keeps scoped tabs after connection errors and retries their original catalog', async () => {
    const target = { id: null, session: {
      ...EMPTY_WORKSPACE, connections: [{ sessionId: scopedId, profileId: 'stored', scope }], activeProfileId: scopedId,
      tabs: [{ id: 'draft', kind: 'sql' as const, profileId: scopedId, title: 'Reports', initialSql: 'select 7', context: {} }],
    } };
    invoke.mockResolvedValueOnce({ ok: false, error: { category: 'network', message: 'Timed out' } });
    await useApp.getState().openWorkspace(target);
    expect(useApp.getState().screen).toBe('connections');
    expect(loadWorkspaces().last?.session.tabs).toEqual(target.session.tabs);

    expect(await useApp.getState().connect(scopedId)).toBe(true);
    expect(useApp.getState().workspaceUnavailable).toEqual([]);
    expect(useApp.getState().activeTabId).toBe('draft');
    expect(invoke).toHaveBeenNthCalledWith(1, 'connection:open', 'stored', { sessionId: scopedId, scope });
    expect(invoke).toHaveBeenNthCalledWith(2, 'connection:open', 'stored', { sessionId: scopedId, scope });
  });

  it('allows cancelling a switch with pending database changes', async () => {
    await useApp.getState().connect('first');
    const id = useApp.getState().openTab({ profileId: 'first', kind: 'table', object: { name: 'table' }, objectKind: 'table' });
    useApp.getState().setGridDraft(id, { rows: {}, inserts: [{ id: 'row', values: {} }] });
    const switching = useApp.getState().newWorkspace('Second');
    useApp.getState().resolveDiscard(false);
    expect(await switching).toBe(false);
    expect(useApp.getState().gridDrafts[id]).toBeDefined();
    expect(loadWorkspaces().saved).toEqual([]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('starts on Connections by default and can open a specific workspace instead', async () => {
    expect(loadWorkspaces().startup).toBe('fresh');
    await useApp.getState().startWorkspace();
    expect(useApp.getState().screen).toBe('connections');
    await useApp.getState().newWorkspace('First');
    const first = useApp.getState().workspaceId!;
    await useApp.getState().newWorkspace('Latest');
    useApp.getState().setWorkspaceStartup('specific', first);
    expect(startupWorkspace(loadWorkspaces())?.id).toBe(first);
    useApp.getState().setWorkspaceStartup('fresh');
    expect(startupWorkspace(loadWorkspaces())).toBeNull();
    expect(loadWorkspaces().last?.id).toBe(useApp.getState().workspaceId);
  });
});
