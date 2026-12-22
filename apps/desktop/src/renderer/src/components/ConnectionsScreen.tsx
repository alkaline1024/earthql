import { TextEditor } from './TextEditor';
import { AppMessage, UiLabel } from './LocalizedText';
import { useAppMessage } from '../app-language';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  DRIVER_LABELS,
  secretFieldsFor,
  type ConnectionProfile,
  type DriverId,
  type ErrorInfo,
  type SecretField,
  type Secrets,
  type TestResult,
  type TreeNode,
  type TlsMode,
} from '@earthql/core';
import { createPortal } from 'react-dom';
import { api, errorInfo, onMenuCommand, uid } from '../api';
import { isQueryAlertLevel, queryAlertLevel, QUERY_ALERT_OPTIONS } from '../../../shared/query-alerts';
import { ENV_PRESETS } from '../../../shared/environments';
import { useApp } from '../store';
import { ContextMenuIcon, ContextMenuItem } from './ContextMenuItem';
import { ContextSubmenu as ConnectionMenuBranch } from './ContextSubmenu';
import { assignConnectionGroup, parseConnectionGroups, type ConnectionGroup } from '../connection-groups';
import { DRIVER_META, DriverIcon, EnvBadge, ErrorView, Modal, Spinner, formatDuration } from './common';
import { ReleaseNotesButton } from './ReleaseNotesDialog';
import { useShortcuts } from './Shortcut';
import { SidebarResizeHandle } from './SidebarResizeHandle';

const DEFAULT_PORTS: Record<DriverId, number> = { postgres: 5432, mysql: 3306, mssql: 1433, databricks: 443 };

function blankProfile(driver: DriverId): ConnectionProfile {
  const base = { id: uid(), name: '', env: ENV_PRESETS[0], createdAt: 0, updatedAt: 0 };
  switch (driver) {
    case 'postgres':
      return { ...base, driver, host: 'localhost', port: 5432, database: 'postgres', user: 'postgres', tls: { mode: 'disable' } };
    case 'mysql':
      return { ...base, driver, host: 'localhost', port: 3306, database: '', user: 'root', tls: { mode: 'disable' } };
    case 'mssql':
      return { ...base, driver, host: 'localhost', port: 1433, database: '', user: 'sa', tls: { mode: 'require' } };
    case 'databricks':
      return { ...base, driver, host: '', httpPath: '', authMode: 'oauth-m2m', clientId: '', catalog: '', schema: '' };
  }
}

export function parseDatabricksJdbc(input: string): { host: string; httpPath: string; schema: string; clientId: string; clientSecret: string; azureTenantId: string } {
  const [address, ...properties] = input.trim().split(';');
  if (!/^jdbc:databricks:\/\//i.test(address)) throw new Error('Enter a Databricks JDBC URL.');
  let url: URL;
  try {
    url = new URL(address.replace(/^jdbc:databricks:/i, 'https:'));
  } catch {
    throw new Error('Invalid Databricks JDBC hostname or port.');
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443')) {
    throw new Error('Databricks JDBC URLs must use a hostname and HTTPS port 443.');
  }
  let schema: string;
  try {
    if (url.pathname.slice(1).includes('/')) throw new Error();
    schema = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error('Invalid JDBC schema.');
  }
  const values = new Map<string, string>();
  const supported = new Set(['httppath', 'authmech', 'auth_flow', 'oauth2clientid', 'oauth2secret', 'azuretenantid']);
  for (const property of properties) {
    if (!property.trim()) continue;
    const equals = property.indexOf('=');
    const key = property.slice(0, equals).trim().toLowerCase();
    if (equals < 0 || !supported.has(key) || values.has(key)) {
      throw new Error('The JDBC URL contains an unsupported, invalid, or duplicate property.');
    }
    values.set(key, property.slice(equals + 1).trim());
  }
  if (values.get('authmech') !== '11' || values.get('auth_flow') !== '1') {
    throw new Error('Only Databricks OAuth M2M JDBC URLs (AuthMech=11, Auth_Flow=1) are supported.');
  }
  const httpPath = values.get('httppath') ?? '';
  const clientId = values.get('oauth2clientid') ?? '';
  const clientSecret = values.get('oauth2secret') ?? '';
  if (!httpPath || !clientId || !clientSecret) {
    throw new Error('The JDBC URL must include httpPath, OAuth2ClientId, and OAuth2Secret.');
  }
  return { host: url.hostname, httpPath, schema, clientId, clientSecret, azureTenantId: values.get('azuretenantid') ?? '' };
}

export function validateProfile(p: ConnectionProfile, secrets: Secrets, storedSecrets: SecretField[] | null): string[] {
  const errs: string[] = [];
  if (!p.name.trim()) errs.push('Name');
  if (!p.host.trim()) errs.push(p.driver === 'databricks' ? 'Server Hostname' : 'Host');
  if (p.driver === 'databricks') {
    if (!p.httpPath.trim()) errs.push('HTTP Path');
    if (p.authMode === 'oauth-m2m' && !p.clientId?.trim()) errs.push('Client ID');
    if (p.authMode === 'oauth-m2m' && !secrets.clientSecret && storedSecrets !== null && !storedSecrets.includes('clientSecret')) errs.push('Client secret');
    if (p.authMode === 'access-token' && !secrets.accessToken && storedSecrets !== null && !storedSecrets.includes('accessToken')) errs.push('Access token');
  } else {
    if (!p.user.trim()) errs.push('Username');
    if (p.driver === 'postgres' && !p.database.trim()) errs.push('Database');
    if (p.ssh) {
      if (!p.ssh.host.trim()) errs.push('SSH host');
      if (!p.ssh.user.trim()) errs.push('SSH user');
      if (!Number.isInteger(p.ssh.port) || p.ssh.port < 1 || p.ssh.port > 65535) errs.push('SSH port');
      if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(p.ssh.hostKeyFingerprint)) errs.push('SSH host-key fingerprint');
      if (p.driver === 'mysql' && p.tls.mode === 'verify') errs.push('SSH with MySQL certificate verification is unsupported');
    }
  }
  return errs;
}

function describe(p: ConnectionProfile): string {
  if (p.driver === 'databricks') return `${p.host || '—'}${p.catalog ? ' : ' + p.catalog : ''}`;
  return `${p.host || '—'}:${p.port}${p.database ? ' : ' + p.database : ''}`;
}

export function ConnectionsScreen({ initialNew, initialProfileId, deferQuickStart, onOpenReleaseNotes }: {
  initialNew?: boolean;
  initialProfileId?: string;
  deferQuickStart?: boolean;
  onOpenReleaseNotes: (trigger: HTMLButtonElement) => void;
}) {
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const { profiles, loadProfiles, connections, connecting, connectErrors, connect, setScreen, moveProfile, disconnectProfile, toast } = useApp();
  const connectedProfiles = new Set(Object.values(connections).map(({ profileId }) => profileId));
  const connectingProfiles = new Set(Object.entries(connecting).flatMap(([id, busy]) => busy ? [connections[id]?.profileId ?? id] : []));
  const [selectedId, setSelectedId] = useState<string | null>(initialProfileId ?? null);
  const [selectedIds, setSelectedIds] = useState<string[]>(initialProfileId ? [initialProfileId] : []);
  const connectableIds = selectedIds.filter((id) =>
    !connectingProfiles.has(id) && (selectedIds.length === 1 || !connectedProfiles.has(id))
  );
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; groupId?: string } | null>(null);
  const [groups, setGroups] = useState<ConnectionGroup[]>(() => {
    try { return parseConnectionGroups(localStorage.getItem('earthql.connectionGroups')); } catch { return []; }
  });
  const backupVersion = useApp((s) => s.backupVersion);
  useEffect(() => {
    try { setGroups(parseConnectionGroups(localStorage.getItem('earthql.connectionGroups'))); }
    catch { setGroups([]); }
  }, [backupVersion]);
  const [groupEditor, setGroupEditor] = useState<{ id?: string; name: string; ids: string[] } | null>(null);
  const [groupError, setGroupError] = useState('');
  const [dragGroup, setDragGroup] = useState<string | null>(null);
  const newConnectionGroup = useRef<string | null>(null);
  const [exportIds, setExportIds] = useState<string[] | null>(null);
  const groupedIds = new Set(groups.flatMap((group) => group.profileIds));
  const sections = [
    ...groups.map((group) => ({ group, items: profiles.filter(({ profile }) => group.profileIds.includes(profile.id)) })),
    { group: null, items: profiles.filter(({ profile }) => !groupedIds.has(profile.id)) },
  ];
  const visibleProfiles = sections.flatMap(({ group, items }) => group?.collapsed ? [] : items);

  function saveGroups(next: ConnectionGroup[]) {
    try {
      localStorage.setItem('earthql.connectionGroups', JSON.stringify(next));
      setGroups(next);
      return true;
    } catch { toast('error', 'Connection groups could not be saved.'); return false; }
  }

  function moveToGroup(ids: string[], groupId: string | null) {
    return saveGroups(assignConnectionGroup(groups, ids, groupId));
  }

  function editGroup(group?: ConnectionGroup) {
    setMenu(null);
    setGroupError('');
    setGroupEditor({ id: group?.id, name: group?.name ?? '', ids: group ? [] : [...selectedIds] });
  }

  function saveGroup(event: FormEvent) {
    event.preventDefault();
    if (!groupEditor) return;
    const name = groupEditor.name.trim();
    if (!name) { setGroupError('Enter a group name.'); return; }
    if (groups.some((group) => group.id !== groupEditor.id && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setGroupError('A group with this name already exists.'); return;
    }
    const next = groupEditor.id
      ? groups.map((group) => group.id === groupEditor.id ? { ...group, name } : group)
      : assignConnectionGroup([...groups, { id: uid(), name, profileIds: [], collapsed: false }], groupEditor.ids, null);
    if (!groupEditor.id) next[next.length - 1].profileIds = groupEditor.ids;
    if (saveGroups(next)) setGroupEditor(null);
  }

  function beginExport(ids: string[] | null) {
    setMenu(null);
    setExportIds(ids);
    setTransfer('export');
  }

  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState<ConnectionProfile | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [quickStartOpen, setQuickStartOpen] = useState(() => {
    if (initialNew || initialProfileId) return false;
    try { return localStorage.getItem('earthql.quickStartSeen') !== 'true'; }
    catch { return false; }
  });

  function dismissQuickStart() {
    setQuickStartOpen(false);
    try { localStorage.setItem('earthql.quickStartSeen', 'true'); }
    catch { /* The guide can still be dismissed in this session. */ }
  }

  const [transfer, setTransfer] = useState<'import' | 'export' | null>(null);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (initialNew) startNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialNew]);

  useEffect(() => {
    if ((!selectedId || !profiles.some(({ profile }) => profile.id === selectedId)) && !draft && !isNew && profiles.length > 0) {
      setSelectedId(profiles[0].profile.id);
      setSelectedIds([profiles[0].profile.id]);
    }
  }, [profiles, selectedId, draft, isNew]);

  useEffect(() => {
    setSelectedIds((ids) => {
      const valid = ids.filter((id) => profiles.some(({ profile }) => profile.id === id));
      return valid;
    });
  }, [profiles]);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const close = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  function selectConnection(id: string, toggle = false, range = false) {
    const ids = visibleProfiles.map(({ profile }) => profile.id);
    if (range) {
      const from = ids.indexOf(anchor.current ?? selectedId ?? id);
      const to = ids.indexOf(id);
      const span = ids.slice(Math.min(Math.max(from, 0), to), Math.max(from, to) + 1);
      setSelectedIds((current) => toggle ? [...new Set([...current, ...span])] : span);
    } else {
      setSelectedIds((current) => toggle ? current.includes(id) ? current.filter((item) => item !== id) : [...current, id] : [id]);
      anchor.current = id;
    }
    setSelectedId(id);
    setIsNew(false);
    setDraft(null);
  }

  function openMenu(id: string | null, x: number, y: number, groupId?: string) {
    if (id && !selectedIds.includes(id)) selectConnection(id);
    setMenu({ x: Math.max(8, Math.min(x, window.innerWidth - 232)), y: Math.max(8, Math.min(y, window.innerHeight - 420)), groupId });
  }

  async function deleteSelected() {
    if (!deleteIds || deleting) return;
    setDeleting(true);
    try {
      for (const id of deleteIds) {
        if (!(await disconnectProfile(id))) return;
        await api.profiles.remove(id);
      }
      setDeleteIds(null);
      setSelectedIds([]);
      setSelectedId(null);
    } catch (e) { toast('error', errorInfo(e).message); }
    finally { await loadProfiles(); setDeleting(false); }
  }

  function startNew(groupId: string | null = null) {
    newConnectionGroup.current = groupId;
    setDraft(null);
    setIsNew(true);
    setSelectedId(null);
    setSelectedIds([]);
  }

  const selected = profiles.find((p) => p.profile.id === selectedId);
  const anyOpen = Object.keys(connections).length > 0;
  const exportable = profiles.some(({ profile }) => profile.driver !== 'databricks');

  return (
    <div className="conn-screen">
      <div className="conn-list" style={{ width: sidebarWidth }} onContextMenu={(e) => { e.preventDefault(); openMenu(null, e.clientX, e.clientY); }}>
        <SidebarResizeHandle />
        <div className="sidebar-top drag">
          <span className="spacer" />
          {anyOpen && (
            <button type="button" className="btn small ghost no-drag" onClick={() => setScreen('workspace')}>
              <UiLabel>Workspace</UiLabel> <span className="sidebar-chevron" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="row" style={{ padding: '0 14px 8px' }}>
          <b style={{ fontSize: 15 }}><UiLabel>Connections</UiLabel></b>
          <span className="spacer" />
          <button className="btn small" onClick={() => startNew()}>
            <UiLabel>＋ New</UiLabel>
          </button>
        </div>
        <div className="row" style={{ padding: '0 14px 8px', flexWrap: 'wrap' }}>
          <button type="button" className="btn small ghost" onClick={() => setQuickStartOpen(true)}><UiLabel>Quick Start</UiLabel></button>
          <span className="spacer" />
          <button className="btn small" title="Import a TablePlus connection file" onClick={() => setTransfer('import')}><UiLabel>Import…</UiLabel></button>
          <button className="btn small" title="Export connections to TablePlus" disabled={!exportable} onClick={() => beginExport(null)}><UiLabel>Export…</UiLabel></button>
        </div>
        <div className="conn-toolbar-divider" role="separator" />
        <div className="scroll grow conn-selection-list" ref={listRef} tabIndex={0} role="listbox" aria-label="Connections" aria-multiselectable="true"
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
              e.preventDefault();
              setSelectedIds(profiles.map(({ profile }) => profile.id));
              setIsNew(false);
            } else if (e.key === 'Escape') { setMenu(null); setSelectedIds(selectedId ? [selectedId] : []); }
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const index = visibleProfiles.findIndex(({ profile }) => profile.id === selectedId);
              const next = visibleProfiles[Math.max(0, Math.min(visibleProfiles.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))];
              if (next) {
                selectConnection(next.profile.id, e.ctrlKey || e.metaKey, e.shiftKey);
                listRef.current?.querySelector(`[data-connection-id="${CSS.escape(next.profile.id)}"]`)?.scrollIntoView({ block: 'nearest' });
              }
            } else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && selectedId) {
              e.preventDefault();
              const rect = listRef.current!.getBoundingClientRect();
              openMenu(selectedId, rect.left + 24, rect.top + 24);
            }
          }}>
          {selectedIds.length > 1 && <div className="conn-selection-count">{selectedIds.length} connections selected</div>}
          {profiles.length === 0 && <div className="tree-msg" style={{ padding: '8px 18px' }}>No saved connections yet.</div>}
          {sections.map(({ group, items }) => (
            <div key={group?.id ?? '__ungrouped'} role="group" aria-label={group?.name ?? 'Ungrouped'}>
              {(group || groups.length > 0) && <button type="button"
                className={`conn-group-header${dragGroup === (group?.id ?? '__ungrouped') ? ' drop-target' : ''}`}
                aria-expanded={group ? !group.collapsed : undefined}
                onClick={() => { if (group) saveGroups(groups.map((item) => item.id === group.id ? { ...item, collapsed: !item.collapsed } : item)); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openMenu(null, e.clientX, e.clientY, group?.id); }}
                onDragOver={(e) => { if (draggingId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragGroup(group?.id ?? '__ungrouped'); setDropTarget(null); } }}
                onDragLeave={() => setDragGroup(null)}
                onDrop={(e) => {
                  e.preventDefault(); e.stopPropagation();
                  if (draggingId) {
                    const ids = selectedIds.includes(draggingId) ? selectedIds : [draggingId];
                    const next = assignConnectionGroup(groups, ids, group?.id ?? null);
                    saveGroups(next.map((item) => item.id === group?.id ? { ...item, collapsed: false } : item));
                  }
                  setDraggingId(null); setDropTarget(null); setDragGroup(null);
                }}>
                <span className={group ? 'chev' : undefined} aria-hidden="true">{group ? '▸' : '·'}</span>
                <span className="grow">{group?.name ?? 'Ungrouped'}</span><span className="muted">{items.length}</span>
              </button>}
              {(!group?.collapsed) && items.map(({ profile }) => (
            <div
              key={profile.id}
              className={`conn-item${selectedIds.includes(profile.id) && !isNew ? ' selected' : ''}${draggingId && (selectedIds.includes(draggingId) ? selectedIds.includes(profile.id) : draggingId === profile.id) ? ' dragging' : ''}${dropTarget?.id === profile.id ? (dropTarget.after ? ' drop-after' : ' drop-before') : ''}`}
              role="option"
              aria-selected={selectedIds.includes(profile.id) && !isNew}
              data-connection-id={profile.id}
              draggable
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                listRef.current?.focus();
                openMenu(profile.id, e.clientX, e.clientY);
              }}
              title="Drag to reorder connections"
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', profile.id);
                if (!selectedIds.includes(profile.id)) selectConnection(profile.id);
                setMenu(null);
                setDraggingId(profile.id);
              }}
              onDragOver={(e) => {
                if (!draggingId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = e.currentTarget.getBoundingClientRect();
                setDropTarget(draggingId === profile.id ? null : { id: profile.id, after: e.clientY > rect.top + rect.height / 2 });
                const list = listRef.current;
                if (list) {
                  const bounds = list.getBoundingClientRect();
                  if (e.clientY < bounds.top + 36) list.scrollTop -= 18;
                  else if (e.clientY > bounds.bottom - 36) list.scrollTop += 18;
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (draggingId) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ids = selectedIds.includes(draggingId) ? selectedIds : [draggingId];
                  if (!ids.includes(profile.id) && moveToGroup(ids, group?.id ?? null)) {
                    moveProfile(ids, profile.id, e.clientY > rect.top + rect.height / 2);
                  }
                }
                setDraggingId(null);
                setDropTarget(null);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTarget(null);
                setDragGroup(null);
              }}
              onClick={(e) => {
                listRef.current?.focus();
                setMenu(null);
                selectConnection(profile.id, e.ctrlKey || e.metaKey, e.shiftKey);
              }}
              onDoubleClick={() => void connect(profile.id)}
            >
              <span className="c-logo"><DriverIcon driver={profile.driver} size={36} /></span>
              <div className="c-name">
                <span className="c-title" title={profile.name || '(unnamed)'}>
                  {profile.name || '(unnamed)'}
                </span>
                <EnvBadge env={profile.env} />
                <span className="conn-status">
                  {connectingProfiles.has(profile.id) ? (
                    <span role="status" aria-label="Connecting" title="Connecting…"><Spinner /></span>
                  ) : connectedProfiles.has(profile.id) ? (
                    <span className="dot" style={{ background: 'var(--ok)' }} title="Connected" />
                  ) : null}
                </span>
              </div>
              <span className="c-sub" title={describe(profile)}>{describe(profile)}</span>
            </div>
              ))}
            </div>
          ))}
        </div>
        <section className="conn-about" aria-label="About EarthQL">
          <img src={import.meta.env.DEV ? "./earthql-dev.png" : "./earthql.png"} alt="" width={72} height={72} />
          <div>
            <div className="conn-about-title">
              <strong>EarthQL</strong>
              <ReleaseNotesButton onOpen={onOpenReleaseNotes} />
            </div>
            <p><UiLabel>Your databases, together in one workspace.</UiLabel></p>
          </div>
        </section>
      </div>

      {menu && createPortal(
        <div className={`conn-context-menu${menu.x + 464 > window.innerWidth ? ' submenu-left' : ''}`} role="menu" aria-label="Connection actions" ref={menuRef}
          style={{ left: menu.x, top: menu.y }}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); setMenu(null); listRef.current?.focus(); }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
              e.preventDefault();
              const activeMenu = (e.target as HTMLElement).closest('[role="menu"]') ?? e.currentTarget;
              const buttons = Array.from(activeMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter((button) => button.closest('[role="menu"]') === activeMenu);
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            }
          }}>
          {menu.groupId && <>
            <ContextMenuItem icon="edit" label="Rename group…" onClick={() => { const group = groups.find((item) => item.id === menu.groupId); if (group) editGroup(group); }} />
            <ContextMenuItem icon="removeGroup" label="Remove group (keep connections)" onClick={() => { saveGroups(groups.filter((item) => item.id !== menu.groupId)); setMenu(null); }} />
            <div className="conn-menu-separator" role="separator" />
          </>}
          <ConnectionMenuBranch label="New" icon={<ContextMenuIcon name="create" />} fitContent>
            <ContextMenuItem icon="connection" label="Connection" onClick={() => { const groupId = menu.groupId; setMenu(null); startNew(groupId ?? null); }} />
            <ContextMenuItem icon="groups" label="Group" onClick={() => editGroup()} />
          </ConnectionMenuBranch>
          <ConnectionMenuBranch label="Import Connections" icon={<ContextMenuIcon name="import" />} fitContent>
            <ContextMenuItem icon="file" label="From File…" onClick={() => { setMenu(null); setTransfer('import'); }} />
          </ConnectionMenuBranch>
          <ConnectionMenuBranch label="Export Connections" icon={<ContextMenuIcon name="export" />} fitContent>
            <ContextMenuItem icon="export" label="All Connections" disabled={!exportable} onClick={() => beginExport(null)} />
            <ContextMenuItem icon="export" label={`Selected (${selectedIds.length})`} disabled={!profiles.some(({ profile }) => selectedIds.includes(profile.id) && profile.driver !== 'databricks')} onClick={() => beginExport([...selectedIds])} />
          </ConnectionMenuBranch>
          <div className="conn-menu-separator" role="separator" />
          <ContextMenuItem icon="connection" label={selectedIds.length > 1 ? `Connects (${selectedIds.length})` : 'Connect'} disabled={!connectableIds.length} onClick={() => {
            setMenu(null);
            for (const id of connectableIds) void connect(id);
          }} />
          <ContextMenuItem icon="disconnect" label={selectedIds.length > 1 ? `Disconnect (${selectedIds.length})` : 'Disconnect'} disabled={!selectedIds.some((id) => connectedProfiles.has(id))} onClick={() => {
            setMenu(null);
            void (async () => { try { for (const id of selectedIds) if (connectedProfiles.has(id)) await disconnectProfile(id); } catch (e) { toast('error', errorInfo(e).message); } })();
          }} />
          <ContextMenuItem icon="copy" label="Duplicate…" disabled={selectedIds.length !== 1} onClick={() => {
            setMenu(null);
            const original = profiles.find(({ profile }) => profile.id === selectedIds[0]);
            if (original) { setDraft({ ...original.profile, id: uid(), name: `${original.profile.name} copy` }); setIsNew(true); }
          }} />
          <ConnectionMenuBranch label="Move to Group" icon={<ContextMenuIcon name="groups" />} fitContent disabled={!selectedIds.length}>
            <ContextMenuItem icon="removeGroup" label="Ungrouped" onClick={() => { moveToGroup(selectedIds, null); setMenu(null); }} />
            {groups.map((group) => <ContextMenuItem key={group.id} icon="groups" label={group.name} onClick={() => { moveToGroup(selectedIds, group.id); setMenu(null); }} />)}
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="addGroup" label="New Group…" onClick={() => editGroup()} />
          </ConnectionMenuBranch>
          <div className="conn-menu-separator" role="separator" />
          <ContextMenuItem icon="default" label="Select all" onClick={() => { setMenu(null); setSelectedIds(profiles.map(({ profile }) => profile.id)); listRef.current?.focus(); }} />
          <ContextMenuItem icon="delete" label={`Delete${selectedIds.length > 1 ? ` ${selectedIds.length} connections` : ' connection'}…`} disabled={!selectedIds.length} destructive onClick={() => { setMenu(null); setDeleteIds([...selectedIds]); }} />
        </div>, document.body)}
      {quickStartOpen && !deferQuickStart && <Modal narrow title="Quick Start" onClose={dismissQuickStart} footer={
        <button type="button" className="btn small" onClick={dismissQuickStart}><UiLabel>Skip</UiLabel></button>
      }>
        <div className="col">
          <p className="muted" style={{ margin: 0 }}><AppMessage id="connectionsScreen.bringYourConnectionsIntoEarthqlAndOpenThem" /></p>
          <div className="col">
            <b>Bring your TablePlus connections</b>
            <span><AppMessage id="connectionsScreen.haveATableplusConnectionFileImportItTo" /></span>
            <div><button type="button" className="btn" onClick={() => {
              dismissQuickStart();
              setTransfer('import');
            }}><UiLabel>Import from TablePlus…</UiLabel></button></div>
          </div>
          <div className="col">
            <b><UiLabel>Add a connection</UiLabel></b>
            <span><AppMessage id="connectionsScreen.forDatabricksHaveYourServerHostnameHttpPath" /></span>
            <div className="row">
              <button type="button" className="btn" onClick={() => { dismissQuickStart(); startNew(); }}><UiLabel>New Connection</UiLabel></button>
              <button type="button" className="btn primary" onClick={() => {
                dismissQuickStart();
                startNew();
                setDraft(blankProfile('databricks'));
              }}>Add Databricks</button>
            </div>
          </div>
          <div className="col">
            <b>Work across connections</b>
            <span><AppMessage id="connectionsScreen.openAnotherConnectionFromConnectionsInTheWorkspace" /></span>
          </div>
        </div>
      </Modal>}
      {groupEditor && <Modal narrow title={groupEditor.id ? 'Rename group' : 'New group'} onClose={() => setGroupEditor(null)}>
        <form onSubmit={saveGroup} style={{ display: 'grid', gap: 12 }}>
          <label><UiLabel>Group name</UiLabel><input className="input" style={{ width: '100%', marginTop: 6 }} autoFocus value={groupEditor.name} onChange={(e) => setGroupEditor({ ...groupEditor, name: e.target.value })} /></label>
          {!groupEditor.id && groupEditor.ids.length > 0 && <span className="muted">Move {groupEditor.ids.length} selected connections into this group.</span>}
          {groupError && <span role="alert" style={{ color: 'var(--danger)' }}><UiLabel>{groupError}</UiLabel></span>}
          <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" type="button" onClick={() => setGroupEditor(null)}><UiLabel>Cancel</UiLabel></button><button className="btn primary" type="submit"><UiLabel>{groupEditor.id ? 'Save' : 'Create group'}</UiLabel></button></div>
        </form>
      </Modal>}
      {deleteIds && <Modal title={`Delete ${deleteIds.length} connection${deleteIds.length === 1 ? '' : 's'}?`} onClose={() => { if (!deleting) setDeleteIds(null); }}>
        <p>This deletes the selected profiles, their Keychain secrets, history and saved queries.</p>
        <ul>{profiles.filter(({ profile }) => deleteIds.includes(profile.id)).map(({ profile }) => <li key={profile.id}>{profile.name || '(unnamed)'}</li>)}</ul>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" disabled={deleting} onClick={() => setDeleteIds(null)}>Keep</button>
          <button className="btn danger" disabled={deleting} onClick={() => void deleteSelected()}><UiLabel>{deleting ? 'Deleting…' : 'Delete'}</UiLabel></button>
        </div>
      </Modal>}
      <div className="conn-detail">
        {isNew && !draft && <DriverPicker onPick={(d) => setDraft(blankProfile(d))} />}
        {isNew && draft && (
          <ProfileEditor
            key={draft.id}
            initial={draft}
            storedSecrets={[]}
            isNew
            onSaved={(p) => {
              setIsNew(false);
              setDraft(null);
              setSelectedId(p.id);
              setSelectedIds([p.id]);
              if (newConnectionGroup.current) moveToGroup([p.id], newConnectionGroup.current);
              newConnectionGroup.current = null;
            }}
            onCancel={() => {
              setIsNew(false);
              setDraft(null);
            }}
          />
        )}
        {!isNew && selected && (
          <ProfileEditor
            key={selected.profile.id + selected.profile.updatedAt}
            initial={selected.profile}
            storedSecrets={selected.storedSecrets}
            connected={connectedProfiles.has(selected.profile.id)}
            connecting={connectingProfiles.has(selected.profile.id)}
            connectError={connectErrors[selected.profile.id]}
            onConnect={() => void connect(selected.profile.id)}
            onStopConnect={connecting[selected.profile.id] ? () => void useApp.getState().stopConnecting(selected.profile.id) : undefined}
            onSaved={() => undefined}
            onDeleted={() => setSelectedId(null)}
            onDuplicate={() => {
              setDraft({ ...selected.profile, id: uid(), name: `${selected.profile.name} copy` });
              setIsNew(true);
            }}
          />
        )}
        {!isNew && !selected && (
          <div className="welcome" style={{ height: '100%' }}>
            <h2 className="welcome-wordmark" aria-label="EarthQL">
              <span aria-hidden="true">Earth</span>
              <img src="./earthql-q.png" alt="" width={192} height={192} />
              <span aria-hidden="true">L</span>
            </h2>
            <ReleaseNotesButton onOpen={onOpenReleaseNotes} />
            <p>Connect to PostgreSQL, MySQL, Databricks or Microsoft SQL Server.</p>
            <button className="btn primary" onClick={() => startNew()}>
              <UiLabel>Add a connection</UiLabel>
            </button>
          </div>
        )}
      </div>
      {transfer && (
        <ConnectionTransfer
          mode={transfer}
          selectedIds={exportIds}
          onClose={() => setTransfer(null)}
        />
      )}
    </div>
  );
}

function ConnectionTransfer({ mode, selectedIds, onClose }: {
  mode: 'import' | 'export';
  selectedIds: string[] | null;
  onClose: () => void;
}) {
  const isImport = mode === 'import';
  const [password, setPassword] = useState('');
  const [scope, setScope] = useState(selectedIds ? 'selected' : 'all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const loadProfiles = useApp((state) => state.loadProfiles);
  const toast = useApp((state) => state.toast);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (isImport) {
        const result = await api.profiles.importTablePlus(password);
        if (!result) return;
        if (result.imported || result.passwordsSaved || result.environmentsUpdated) await loadProfiles();
        const details = [
          result.duplicates ? `${result.duplicates} already saved` : '',
          result.skipped ? `${result.skipped} unsupported or incomplete` : '',
        ].filter(Boolean);
        const profiles = `Imported ${result.imported} ${result.imported === 1 ? 'connection' : 'connections'}${details.length ? ` (${details.join(', ')})` : ''}.`;
        const passwords = result.passwordsSaved ? ` Saved ${result.passwordsSaved} database ${result.passwordsSaved === 1 ? 'password' : 'passwords'} in Keychain.` : '';
        const environments = result.environmentsUpdated ? ` Updated ${result.environmentsUpdated} ${result.environmentsUpdated === 1 ? 'environment' : 'environments'}.` : '';
        toast(result.imported || result.passwordsSaved || result.environmentsUpdated ? 'ok' : 'info', profiles + passwords + environments, 'Import');
        if (result.passwordsFailed) toast('error', `Keychain could not save ${result.passwordsFailed} database ${result.passwordsFailed === 1 ? 'password' : 'passwords'}. Try importing the file again.`);
      } else {
        const result = await api.profiles.exportTablePlus(scope === 'selected' ? selectedIds : null, password);
        if (!result) return;
        toast('ok', `Exported ${result.exported} ${result.exported === 1 ? 'connection' : 'connections'}.${result.skipped ? ` ${result.skipped} unsupported ${result.skipped === 1 ? 'profile' : 'profiles'} skipped.` : ''}`, 'Export');
        if (result.reviewTls) toast('info', `Review SSL settings in TablePlus for ${result.reviewTls} ${result.reviewTls === 1 ? 'connection' : 'connections'}.`);
      }
      onClose();
    } catch (e) {
      setError(errorInfo(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal narrow title={isImport ? 'Import from TablePlus' : 'Export to TablePlus'} onClose={() => !busy && onClose()}>
      <form onSubmit={(event) => void submit(event)} style={{ display: 'grid', gap: 12 }}>
        <p className="muted" style={{ margin: 0 }}>
          <AppMessage id={isImport ? 'connectionsScreen.tablePlusImportHelp' : 'connectionsScreen.tablePlusExportHelp'} />
        </p>
        {!isImport && selectedIds && (
          <label>
            <UiLabel>Connections</UiLabel>
            <select aria-label="Connections to export" style={{ width: '100%' }} value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)}>
              <option value="selected">Selected ({selectedIds.length})</option>
              <option value="all">All supported connections</option>
            </select>
          </label>
        )}
        <label>
          {isImport ? 'File password (if set)' : 'File password'}
          <input autoFocus aria-label="File password" style={{ width: '100%' }} type="password" autoComplete="off" value={password} required={!isImport} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {error && <ErrorView error={error} compact />}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" type="button" disabled={busy} onClick={onClose}><UiLabel>Cancel</UiLabel></button>
          <button className="btn primary" type="submit" disabled={busy || (!isImport && !password)}>
            <UiLabel>{busy ? <Spinner /> : isImport ? 'Choose File…' : 'Save File…'}</UiLabel>
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DriverPicker({ onPick }: { onPick: (d: DriverId) => void }) {
  return (
    <div>
      <h1><UiLabel>New connection</UiLabel></h1>
      <p className="muted"><AppMessage id="connectionsScreen.chooseADatabaseType" /></p>
      <div className="driver-grid">
        {(Object.keys(DRIVER_LABELS) as DriverId[]).map((d) => (
          <div key={d} className="driver-card" onClick={() => onPick(d)}>
            <span className="d-ico" style={{ background: DRIVER_META[d].color }}>
              {DRIVER_META[d].short}
            </span>
            <b>{DRIVER_LABELS[d]}</b>
            <span className="d-sub">{DRIVER_META[d].sub}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const SECRET_LABEL: Record<SecretField, string> = { password: 'Password', clientSecret: 'Client secret', accessToken: 'Access token' };

function ProfileEditor({
  initial,
  storedSecrets,
  isNew,
  connected,
  connecting,
  connectError,
  onConnect,
  onStopConnect,
  onSaved,
  onCancel,
  onDeleted,
  onDuplicate,
}: {
  initial: ConnectionProfile;
  storedSecrets: SecretField[] | null;
  isNew?: boolean;
  connected?: boolean;
  connecting?: boolean;
  connectError?: ReturnType<typeof errorInfo>;
  onConnect?: () => void;
  onStopConnect?: () => void;
  onSaved: (p: ConnectionProfile) => void;
  onCancel?: () => void;
  onDeleted?: () => void;
  onDuplicate?: () => void;
}) {
  const text = useAppMessage();
  const sc = useShortcuts();
  const { loadProfiles, connect, disconnectProfile, toast } = useApp();
  const [p, setP] = useState<ConnectionProfile>(initial);
  const [secrets, setSecrets] = useState<Secrets>({});
  const [clearSecret, setClearSecret] = useState<Partial<Record<SecretField, boolean>>>({});
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [databasePicker, setDatabasePicker] = useState(false);
  const [databases, setDatabases] = useState<TreeNode[]>([]);
  const [databaseSearch, setDatabaseSearch] = useState('');
  const [databaseLoading, setDatabaseLoading] = useState(false);
  const [databaseError, setDatabaseError] = useState<ErrorInfo | null>(null);
  const [jdbcMessage, setJdbcMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const databaseRequest = useRef(0);
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => onMenuCommand((command) => {
    if (command === 'save' && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
      saveButton.current?.click();
    }
  }), []);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = useMemo(() => JSON.stringify(p) !== JSON.stringify(initial) || Object.values(secrets).some(Boolean) || Object.values(clearSecret).some(Boolean), [p, initial, secrets, clearSecret]);

  const set = <K extends string>(k: K, v: unknown) => setP((x) => ({ ...x, [k]: v }) as ConnectionProfile);
  const secretFields = secretFieldsFor(p as any);

  const validation = useMemo(() => validateProfile(p, secrets, storedSecrets), [p, secrets, storedSecrets]);

  const secretsToSend = (): Secrets => {
    const out: Secrets = {};
    for (const f of secretFields) {
      if (secrets[f]) out[f] = secrets[f];
      else if (clearSecret[f]) out[f] = '';
    }
    return out;
  };

  function pasteJdbc(input: string) {
    try {
      const { clientSecret, ...settings } = parseDatabricksJdbc(input);
      setP((current) => current.driver === 'databricks'
        ? { ...current, ...settings, catalog: '', authMode: 'oauth-m2m' }
        : current);
      setSecrets({ clientSecret });
      setClearSecret({});
      setTest(null);
      setJdbcMessage({ ok: true, text: 'JDBC settings applied. Review and save the connection.' });
    } catch (e) {
      setJdbcMessage({ ok: false, text: e instanceof Error ? e.message : 'Invalid Databricks JDBC URL.' });
    }
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.profiles.test(p, secretsToSend()));
    } catch (e) {
      setTest({ ok: false, steps: [], error: errorInfo(e) });
    } finally {
      setTesting(false);
    }
  }

  async function pickDatabase() {
    const request = ++databaseRequest.current;
    setDatabasePicker(true);
    setDatabaseSearch('');
    setDatabases([]);
    setDatabaseError(null);
    setDatabaseLoading(true);
    try {
      const nodes = await api.profiles.databases(p, secretsToSend());
      if (request === databaseRequest.current) setDatabases(nodes);
    } catch (e) {
      if (request === databaseRequest.current) setDatabaseError(errorInfo(e));
    } finally {
      if (request === databaseRequest.current) setDatabaseLoading(false);
    }
  }

  async function save(andConnect = false) {
    setSaveErr(null);
    if (validation.length) {
      setSaveErr(`Fill in: ${validation.join(', ')}`);
      return;
    }
    setSaving(true);
    try {
      if (connected && !(await disconnectProfile(p.id))) return;
      const s = await api.profiles.save({ ...p, name: p.name.trim(), host: p.host.trim() } as ConnectionProfile, secretsToSend());
      await loadProfiles();
      setSecrets({});
      setClearSecret({});
      onSaved(s.profile);
      toast('ok', `Saved “${s.profile.name}”. Secrets are stored in the macOS Keychain.`);
      if (andConnect) await connect(s.profile.id);
    } catch (e) {
      setSaveErr(errorInfo(e).message);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    try {
      if (!(await disconnectProfile(p.id))) return;
      await api.profiles.remove(p.id);
      await loadProfiles();
      onDeleted?.();
      toast('info', `Deleted “${p.name}” and its Keychain secrets.`);
    } catch (e) { toast('error', errorInfo(e).message); }
  }

  const tlsModes: { mode: TlsMode; label: string }[] = [
    { mode: 'disable', label: 'Off' },
    { mode: 'require', label: p.driver === 'mssql' ? 'Encrypt (trust cert)' : 'Required' },
    { mode: 'verify', label: 'Verify certificate' },
  ];

  return (
    <div style={{ maxWidth: 720 }}>
      <div className="row" style={{ marginBottom: 16 }}>
        <DriverIcon driver={p.driver} size={30} />
        <div className="grow">
          <h1>{isNew ? `New ${DRIVER_LABELS[p.driver]} connection` : p.name || '(unnamed)'}</h1>
          <span className="muted">{DRIVER_LABELS[p.driver]}</span>
        </div>
        {!isNew && (
          <>
            {connected && !connecting ? (
              <span className="pill ok"><UiLabel>Connected</UiLabel></span>
            ) : (
              <>
                <button type="button" className="btn primary" onClick={onConnect} disabled={connecting || dirty} aria-busy={connecting}>
                  {connecting ? <Spinner /> : null} <UiLabel>Connect</UiLabel>
                </button>
                {connecting && onStopConnect && <button type="button" className="btn icon ghost"
                  aria-label="Stop connecting" title="Stop connecting" onClick={onStopConnect}>
                  <MaterialIcon name="stop" />
                </button>}
              </>
            )}
          </>
        )}
      </div>

      {connectError && !isNew && (
        <div style={{ marginBottom: 16 }}>
          <ErrorView error={connectError} />
        </div>
      )}

      <div className="form">
        <span className="lbl"><UiLabel>Name</UiLabel></span>
        <input className="input" value={p.name} placeholder={text('connectionsScreen.eGOrdersDb')} onChange={(e) => set('name', e.target.value)} autoFocus={isNew} />

        <span className="lbl"><UiLabel>Environment</UiLabel></span>
        <div className="env-chips">
          {ENV_PRESETS.map((e) => (
            <span
              key={e.name}
              className={`env-chip${p.env.name === e.name && p.env.color === e.color ? ' on' : ''}`}
              style={{ '--env': e.color } as CSSProperties}
              onClick={() => set('env', e)}
            >
              <span className="dot" style={{ background: e.color }} />
              {e.name}
            </span>
          ))}
          <input className="input" style={{ width: 120 }} value={p.env.name} onChange={(e) => set('env', { ...p.env, name: e.target.value })} title="Custom label" />
          <input type="color" value={p.env.color} onChange={(e) => set('env', { ...p.env, color: e.target.value })} title="Colour" style={{ width: 28, height: 24, border: 'none', background: 'none' }} />
        </div>
        <span className="help"><AppMessage id="connectionsScreen.shownOnEveryTabAndOnEveryWrite" /></span>

        <label className="lbl" htmlFor="query-alert-level"><UiLabel>Alert level</UiLabel></label>
        <select id="query-alert-level" className="select" value={queryAlertLevel(p)} onChange={(event) => {
          if (isQueryAlertLevel(event.target.value)) set('queryAlertLevel', event.target.value);
        }}>
          {QUERY_ALERT_OPTIONS.map(({ value, label }) => <option key={value} value={value}><UiLabel>{label}</UiLabel></option>)}
        </select>
        <span className="help"><AppMessage id="connectionsScreen.appliesToSqlQueriesRunFromThisConnection" /></span>


        {p.driver === 'databricks' ? (
          <>
            <label className="lbl" htmlFor="databricks-jdbc">JDBC URL</label>
            <input
              id="databricks-jdbc"
              className="input mono"
              type="password"
              value=""
              autoComplete="off"
              placeholder={text('connectionsScreen.pasteADatabricksOauthM2mJdbcUrl')}
              onChange={() => {}}
              onPaste={(e) => { e.preventDefault(); pasteJdbc(e.clipboardData.getData('text')); }}
            />
            <span className="help"><AppMessage id="connectionsScreen.pasteToFillTheConnectionFieldsTheUrl" /></span>
            {jdbcMessage && <span className="help" style={jdbcMessage.ok ? undefined : { color: 'var(--danger)' }} role="status"><UiLabel>{jdbcMessage.text}</UiLabel></span>}
            <span className="lbl">Server Hostname</span>
            <input className="input mono" value={p.host} placeholder="dbc-a1b2c3d4-e5f6.cloud.databricks.com" onChange={(e) => set('host', e.target.value)} />
            <span className="lbl">HTTP Path</span>
            <input className="input mono" value={p.httpPath} placeholder="/sql/1.0/warehouses/1234567890abcdef" onChange={(e) => set('httpPath', e.target.value)} />
            <span className="help"><AppMessage id="connectionsScreen.fromTheSqlWarehouseConnectionDetails" /></span>
            <span className="lbl"><UiLabel>Authentication</UiLabel></span>
            <div className="segmented">
              <button className={p.authMode === 'oauth-m2m' ? 'on' : ''} onClick={() => set('authMode', 'oauth-m2m')}>
                OAuth M2M (service principal)
              </button>
              <button className={p.authMode === 'access-token' ? 'on' : ''} onClick={() => set('authMode', 'access-token')}>
                <UiLabel>Access token</UiLabel>
              </button>
            </div>
            {p.authMode === 'oauth-m2m' ? (
              <>
                <span className="lbl">Client ID</span>
                <input className="input mono" value={p.clientId ?? ''} placeholder={text('connectionsScreen.servicePrincipalApplicationId')} onChange={(e) => set('clientId', e.target.value)} />
                {/azuredatabricks\.net/i.test(p.host) && (
                  <>
                    <span className="lbl">Azure tenant ID</span>
                    <input className="input mono" value={p.azureTenantId ?? ''} placeholder={text('connectionsScreen.optionalOnlyForMicrosoftEntraIdServicePrincipals')} onChange={(e) => set('azureTenantId', e.target.value)} />
                  </>
                )}
              </>
            ) : null}
            <span className="lbl">Catalog</span>
            <input className="input" value={p.catalog ?? ''} placeholder={text('connectionsScreen.optionalEGMain')} onChange={(e) => set('catalog', e.target.value)} />
            <span className="lbl">Schema</span>
            <input className="input" value={p.schema ?? ''} placeholder={text('connectionsScreen.optionalEGDefault')} onChange={(e) => set('schema', e.target.value)} />
          </>
        ) : (
          <>
            <span className="lbl"><UiLabel>{p.driver === 'mssql' ? 'Server Hostname' : 'Host'}</UiLabel></span>
            <div className="row">
              <input className="input mono grow" value={p.host} onChange={(e) => set('host', e.target.value)} />
              <span className="muted"><UiLabel>Port</UiLabel></span>
              <input
                className="input mono"
                style={{ width: 80 }}
                value={p.port || ''}
                placeholder={String(DEFAULT_PORTS[p.driver])}
                onChange={(e) => set('port', Number(e.target.value.replace(/\D/g, '')) || 0)}
              />
            </div>
            <span className="lbl"><UiLabel>SSH tunnel</UiLabel></span>
            <label className="check"><input type="checkbox" checked={!!p.ssh}
              onChange={(event) => set('ssh', event.target.checked ? { host: '', port: 22, user: '', hostKeyFingerprint: '' } : undefined)} /><UiLabel>Connect through SSH</UiLabel></label>
            {p.ssh && <>
              <span className="lbl">SSH host</span>
              <div className="row">
                <input className="input mono grow" aria-label="SSH host" value={p.ssh.host} onChange={(event) => set('ssh', { ...p.ssh, host: event.target.value })} />
                <span className="muted"><UiLabel>Port</UiLabel></span>
                <input className="input mono" style={{ width: 80 }} aria-label="SSH port" value={p.ssh.port || ''}
                  onChange={(event) => set('ssh', { ...p.ssh, port: Number(event.target.value.replace(/\D/g, '')) || 0 })} />
              </div>
              <span className="lbl">SSH user</span>
              <input className="input mono" aria-label="SSH user" value={p.ssh.user} onChange={(event) => set('ssh', { ...p.ssh, user: event.target.value })} />
              <span className="lbl"><UiLabel>Host-key fingerprint</UiLabel></span>
              <input className="input mono" aria-label="SSH host-key fingerprint" value={p.ssh.hostKeyFingerprint} placeholder="SHA256:…"
                onChange={(event) => set('ssh', { ...p.ssh, hostKeyFingerprint: event.target.value.trim() })} />
              <span className="help"><AppMessage id="connectionsScreen.verifyTheSha256FingerprintIndependentlyAuthenticationUsesKeys" /></span>
            </>}
            <span className="lbl"><UiLabel>Database</UiLabel></span>
            <div className="row">
              <input
                className="input mono grow"
                value={p.database ?? ''}
                placeholder={p.driver === 'mssql' ? text('connectionsScreen.optionalLoginDefault') : p.driver === 'mysql' ? text('connectionsScreen.optionalDefaultDatabase') : ''}
                onChange={(e) => set('database', e.target.value)}
              />
              {p.driver === 'mssql' && <button type="button" className="btn" aria-label="Choose database" title="Choose database" onClick={() => void pickDatabase()}>…</button>}
            </div>
            <span className="lbl"><UiLabel>Username</UiLabel></span>
            <input className="input mono" value={p.user} onChange={(e) => set('user', e.target.value)} />
            {p.driver === 'mssql' && <span className="help"><AppMessage id="connectionsScreen.sqlServerAuthenticationSqlLogin" /></span>}
          </>
        )}

        {secretFields.map((f) => (
          <SecretInput
            key={f}
            label={SECRET_LABEL[f]}
            stored={clearSecret[f] ? false : storedSecrets === null ? null : storedSecrets.includes(f)}
            value={secrets[f] ?? ''}
            onChange={(v) => setSecrets((s) => ({ ...s, [f]: v }))}
            onForget={() => setClearSecret((c) => ({ ...c, [f]: true }))}
          />
        ))}
        <span className="help"><AppMessage id="connectionsScreen.earthqlUsesFreeAdHocSigningAfterAn" /></span>

        {p.driver !== 'databricks' && (
          <>
            <span className="lbl">TLS</span>
            <div className="segmented">
              {tlsModes.map((m) => (
                <button key={m.mode} className={p.tls.mode === m.mode ? 'on' : ''} onClick={() => set('tls', { ...p.tls, mode: m.mode })}>
                  <UiLabel>{m.label}</UiLabel>
                </button>
              ))}
            </div>
            {p.tls.mode === 'verify' && (
              <>
                <span className="lbl"><UiLabel>CA certificate</UiLabel></span>
                <TextEditor
                  className="textarea"
                  label="CA certificate"
                  rows={4}
                  placeholder={text('connectionsScreen.optionalPemBeginCertificateLeaveEmptyToUse')}
                  value={p.tls.caCert ?? ''}
                  onChange={(caCert) => set('tls', { ...p.tls, caCert })}
                />
                <span className="lbl">Server name</span>
                <input className="input mono" placeholder={text('connectionsScreen.optionalOverrideForCertificateHostName')} value={p.tls.serverName ?? ''} onChange={(e) => set('tls', { ...p.tls, serverName: e.target.value })} />
              </>
            )}
            {p.tls.mode === 'require' && <span className="help"><AppMessage id="connectionsScreen.trafficIsEncryptedButTheServerCertificateIs" /></span>}
          </>
        )}
        {p.driver === 'databricks' && (
          <>
            <span className="lbl">TLS</span>
            <span className="muted"><AppMessage id="connectionsScreen.alwaysOnHttpsToTheWorkspace" /></span>
          </>
        )}
      </div>

      {databasePicker && <Modal narrow title="Choose database" onClose={() => { databaseRequest.current++; setDatabasePicker(false); }}>
        <input className="input" style={{ width: '100%', marginBottom: 10 }} autoFocus placeholder={text('connectionsScreen.searchDatabases')} value={databaseSearch} onChange={(e) => setDatabaseSearch(e.target.value)} />
        {databaseLoading ? <div className="muted"><Spinner /> Loading databases…</div> : databaseError ? <ErrorView error={databaseError} /> : (
          <div className="database-picker-list">
            {databases.filter((node) => node.name.toLocaleLowerCase().includes(databaseSearch.toLocaleLowerCase())).map((node) => (
              <button type="button" className="database-picker-item" key={node.name} onClick={() => { set('database', node.name); setDatabasePicker(false); }}>
                <span>{node.name}</span>{node.detail && <span className="muted small">{node.detail}</span>}
              </button>
            ))}
            {!databases.some((node) => node.name.toLocaleLowerCase().includes(databaseSearch.toLocaleLowerCase())) && <div className="muted">No databases found.</div>}
          </div>
        )}
      </Modal>}

      <div className="row" style={{ marginTop: 22, gap: 8 }}>
        <button className="btn" onClick={() => void runTest()} disabled={testing}>
          {testing ? <Spinner /> : null} <UiLabel>Test Connection</UiLabel>
        </button>
        <span className="spacer" />
        {saveErr && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{saveErr}</span>}
        {isNew && (
          <button className="btn" onClick={onCancel}>
            <UiLabel>Cancel</UiLabel>
          </button>
        )}
        <button ref={saveButton} className="btn" aria-keyshortcuts={sc.aria('save')} title={sc.hint('Save connection', 'save')} onClick={() => void save(false)} disabled={saving || (!isNew && !dirty)}>
          <UiLabel>Save</UiLabel>
        </button>
        <button className="btn primary" onClick={() => void save(true)} disabled={saving} aria-busy={saving}>
          {saving ? <Spinner /> : null} <UiLabel>{isNew ? 'Save & Connect' : 'Save & Reconnect'}</UiLabel>
        </button>
      </div>

      {testing && p.driver === 'databricks' && (
        <p className="muted small" style={{ marginTop: 8 }}>
          Opening a session can take a few minutes while a stopped SQL warehouse starts.
        </p>
      )}
      {test && <TestResultView result={test} />}

      {!isNew && (
        <div className="row" style={{ marginTop: 28, borderTop: '1px solid var(--line)', paddingTop: 14 }}>
          <button className="btn small" onClick={onDuplicate}>
            <UiLabel>Duplicate</UiLabel>
          </button>
          {connected && (
            <button className="btn small" onClick={() => { void disconnectProfile(p.id).catch((e) => toast('error', errorInfo(e).message)); }}>
              <UiLabel>Disconnect</UiLabel>
            </button>
          )}
          <span className="spacer" />
          {confirmDelete ? (
            <>
              <span className="small">Delete this profile, its Keychain secrets, history and saved queries?</span>
              <button className="btn small" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
              <button className="btn small danger" onClick={() => void remove()}>
                <UiLabel>Delete</UiLabel>
              </button>
            </>
          ) : (
            <button className="btn small ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirmDelete(true)}>
              <UiLabel>Delete connection</UiLabel>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SecretInput({
  label,
  stored,
  value,
  onChange,
  onForget,
}: {
  label: string;
  stored: boolean | null;
  value: string;
  onChange: (v: string) => void;
  onForget: () => void;
}) {
  const text = useAppMessage();
  return (
    <>
      <span className="lbl"><UiLabel>{label}</UiLabel></span>
      <div className="row">
        <input
          className="input mono grow"
          type="password"
          autoComplete="off"
          value={value}
          placeholder={stored === null ? text('connectionsScreen.leaveBlankToUseASavedKeychainValue')
            : stored ? text('connectionsScreen.savedInKeychainTypeToReplace') : ''}
          onChange={(e) => onChange(e.target.value)}
        />
        {stored !== false && !value && (
          <button className="btn small ghost" onClick={onForget} title="Remove the saved value from the Keychain when you save">
            <UiLabel>Forget</UiLabel>
          </button>
        )}
      </div>
    </>
  );
}

function TestResultView({ result }: { result: TestResult }) {
  return (
    <div style={{ marginTop: 16 }}>
      <div className="row">
        {result.ok ? <span className="pill ok">✓ Connection works</span> : <span className="pill danger">✕ Connection failed</span>}
        {result.serverVersion && <span className="muted small">{result.serverVersion}</span>}
      </div>
      <div className="steps">
        {result.steps.map((s, i) => (
          <div key={i} className="step">
            <span className={s.ok ? 's-ok' : 's-bad'}>{s.ok ? '✓' : '✕'}</span>
            <span>{s.name}</span>
            {s.detail && <span className="muted">— {s.detail}</span>}
            {s.durationMs > 0 && <span className="s-time">{formatDuration(s.durationMs)}</span>}
          </div>
        ))}
      </div>
      {result.error && <ErrorView error={result.error} />}
    </div>
  );
}
