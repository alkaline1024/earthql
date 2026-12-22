import { UiLabel } from './LocalizedText';
import { useAppMessage } from '../app-language';
import { MaterialIcon } from './MaterialIcon';
import { isQueryAlertLevel, queryAlertLevel, QUERY_ALERT_OPTIONS } from '../../../shared/query-alerts';
import { THEME_OPTIONS } from '../themes';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { describePath, DRIVER_LABELS, type ErrorInfo, type ObjectPath, type TreeNode } from '@earthql/core';
import { api, errorInfo, uid } from '../api';
import { connectionName, containerKey, noteError, orderedConnectionIds, pinnedTableKey, useApp, type Theme } from '../store';
import { TableGroupMenu, TableTreeContextMenu, TableTreeSelection } from './TableTreeSelection';
import { useTableTreeSelection } from './table-tree-selection-context';
import { treeNodeIsAncestor, treeNodeKey } from '../tree-selection';
import { canDropTableNodes, TABLE_GROUP_DRAG_TYPE, TABLE_NODES_DRAG_TYPE, tableGroupContainer, tableNodesDragData, type TableGroup } from '../table-groups';
import type { TableAction } from '../../../shared/table-actions';
import { TableImportDialog } from './TableImportDialog';
import { ContextSubmenu } from './ContextSubmenu';
import type { TableImportFormat } from '../../../shared/api';
import { SaveIndicator } from './SaveIndicator';
import { objectHasUnsavedChanges, objectIsSaving } from '../unsaved-changes';
import { DriverIcon, EnvBadge, ErrorView, Modal, Spinner, categoryTitle } from './common';
import { useShortcuts } from './Shortcut';
import { effectiveAccelerator, matchesAccelerator } from '../../../shared/keybindings';

import { QueryLibrary } from './QueryLibrary';
import { SidebarResizeHandle } from './SidebarResizeHandle';
import { ContextMenuIcon, ContextMenuItem } from './ContextMenuItem';
import { ObjectIcon } from './ObjectIcon';
import { ObjectSearch } from './ObjectSearch';
import { SchemaTools } from './SchemaTools';
import { canGroupConnections, connectionBlocks, connectionDropIndicator, connectionDropZone, connectionTabGroup, type ConnectionDropZone } from '../connection-tab-groups';
import { addTreeNodesToBookmarks, createFavoriteFolder, favoriteEntryKey, moveFavoriteEntries, moveFavoriteEntry, removeFavoriteFolder, selectFavoriteKeys, type FavoriteEntry, type FavoriteFolder, type TableFavorite } from '../table-favorites';

function nodePathAsContainer(n: TreeNode): Partial<ObjectPath> {
  if (n.kind === 'catalog') return { catalog: n.name };
  if (n.kind === 'database') return { ...n.path, database: n.name };
  if (n.kind === 'schema') return { ...n.path, schema: n.name };
  return n.path;
}

export function treeNodeFullPath(node: TreeNode): string {
  return describePath(node.hasChildren ? nodePathAsContainer(node) : node.path);
}

interface ConnectionDropTarget {
  id: string;
  zone: ConnectionDropZone;
  outsideGroup?: boolean;
}

type ConnectionDrag = { kind: 'connection'; ids: string[] } | { kind: 'group'; id: string };

type ConnectionMenu = { x: number; y: number; trigger: HTMLElement; alignRight: boolean } & (
  | { sessionId: string; details?: boolean; groupId?: never; selectedIds?: string[] }
  | { groupId: string; sessionId?: never; details?: never }
);

function railDropTarget(event: DragEvent<HTMLElement>, kind: ConnectionDrag['kind']): ConnectionDropTarget | null {
  if (kind === 'group' && event.target instanceof Element) {
    const block = event.target.closest('.connection-switcher-group') ?? event.target.closest('[data-connection-id]');
    const row = block instanceof HTMLElement && block.dataset.connectionId ? block : block?.querySelector<HTMLElement>('[data-connection-id]');
    if (row?.dataset.connectionId && block) {
      const { top, height } = block.getBoundingClientRect();
      return { id: row.dataset.connectionId, zone: event.clientY < top + height / 2 ? 'before' : 'after' };
    }
  }
  const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-connection-id]') : null;
  if (button?.dataset.connectionId) {
    const { top, height } = button.getBoundingClientRect();
    return { id: button.dataset.connectionId, zone: connectionDropZone(top, height, event.clientY) };
  }
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-connection-id]'));
  const index = rows.findIndex((row) => row.getBoundingClientRect().top > event.clientY);
  const next = rows[index];
  const previous = index < 0 ? rows.at(-1) : rows[index - 1];
  const id = (next ?? previous)?.dataset.connectionId;
  if (!id) return null;
  const insideGroup = !!next && next.parentElement === previous?.parentElement && next.parentElement?.classList.contains('connection-switcher-group');
  return { id, zone: next ? 'before' : 'after', outsideGroup: !insideGroup };
}

export function Sidebar({ hidden = false, expanded = false, onShow, onCollapse, titlebarControl }: {
  hidden?: boolean;
  expanded?: boolean;
  onShow?: () => void;
  onCollapse?: () => void;
  titlebarControl?: ReactNode;
}) {
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const text = useAppMessage();
  const sc = useShortcuts();
  const section = useApp((s) => s.sidebarSection);
  const setSection = useApp((s) => s.setSidebarSection);
  const activeSql = useApp((s) => s.tabs.some((t) => t.id === s.activeTabId && t.kind === 'sql' && t.profileId === s.activeProfileId));
  const { activeProfileId, connections, setActiveProfile, setScreen, newSqlTab, disconnect, connect, stopConnecting } = useApp();
  const connecting = useApp((s) => s.connecting);
  const profiles = useApp((s) => s.profiles);
  const workspaceUnavailable = useApp((s) => s.workspaceUnavailable);
  const connectionOrder = useApp((s) => s.sidebarConnectionOrder);
  const moveConnection = useApp((s) => s.moveConnection);
  const groupSelectedConnections = useApp((s) => s.groupSelectedConnections);
  const workspaceRevision = useApp((s) => s.workspaceRevision);
  const moveConnectionGroup = useApp((s) => s.moveConnectionGroup);
  const tabConnectionGroups = useApp((s) => s.connectionTabGroups);
  const separateConnection = useApp((s) => s.separateConnection);
  const ungroupConnections = useApp((s) => s.ungroupConnections);
  const addOtherOpenConnectionsToGroup = useApp((s) => s.addOtherOpenConnectionsToGroup);
  const conn = activeProfileId ? connections[activeProfileId] : undefined;
  const summary = profiles.find((p) => p.profile.id === conn?.profileId);
  const openConnections = orderedConnectionIds(connections, connectionOrder).flatMap((id) => {
    const connection = connections[id];
    const profile = profiles.find((p) => p.profile.id === connection.profileId)?.profile;
    return profile ? [{ id, profile, connection }] : [];
  });
  const openingIds = Object.keys(connecting).filter((id) => connecting[id] && !connections[id]);
  const openingIdSet = new Set(openingIds);
  const sidebarConnectionIds = [...new Set([...connectionOrder, ...Object.keys(connections), ...openingIds])]
    .filter((id) => Object.hasOwn(connections, id) || openingIdSet.has(id));
  const showSwitcher = expanded || openConnections.length > 1 || openingIds.length > 0;
  const openById = new Map(openConnections.map((item) => [item.id, item]));
  const blocks = connectionBlocks(sidebarConnectionIds, tabConnectionGroups);
  const connectionListRef = useRef<HTMLElement>(null);
  const [selectedConnections, setSelectedConnections] = useState<string[]>([]);
  const selectionAnchor = useRef<string | null>(null);
  const visibleOrder = blocks.flatMap(({ ids }) => ids);
  const selection = visibleOrder.filter((id) => selectedConnections.includes(id));

  useEffect(() => {
    setSelectedConnections([]);
    selectionAnchor.current = null;
  }, [workspaceRevision]);
  useEffect(() => {
    setSelectedConnections((ids) => {
      const visible = ids.filter((id) => Object.hasOwn(connections, id));
      return ids.length === visible.length ? ids : visible;
    });
  }, [connections]);

  function selectConnectionRow(id: string, toggle: boolean, range: boolean) {
    if (range) {
      const end = visibleOrder.indexOf(id);
      if (end < 0) return;
      const anchor = visibleOrder.indexOf(selectionAnchor.current ?? activeProfileId ?? id);
      const start = anchor < 0 ? end : anchor;
      const selectedRange = visibleOrder.slice(Math.min(start, end), Math.max(start, end) + 1);
      if (selectionAnchor.current === null) selectionAnchor.current = visibleOrder[start];
      setSelectedConnections(toggle ? [...new Set([...selection, ...selectedRange])] : selectedRange);
      return;
    }
    selectionAnchor.current = id;
    if (toggle) {
      setSelectedConnections(selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id]);
    } else {
      setSelectedConnections([id]);
      setActiveProfile(id);
    }
  }

  function focusConnectionRow(id: string) {
    requestAnimationFrame(() => connectionListRef.current?.querySelector<HTMLElement>(`[data-connection-id="${CSS.escape(id)}"]`)?.focus());
  }

  const [connectionDrag, setConnectionDrag] = useState<ConnectionDrag | null>(null);
  const [connectionDrop, setConnectionDrop] = useState<ConnectionDropTarget | null>(null);
  const targetBlock = connectionDrop ? blocks.find(({ ids }) => ids.includes(connectionDrop.id)) : undefined;
  const groupDrop = connectionDrag?.kind === 'group' && !!targetBlock?.groupId && targetBlock.ids.length > 1;
  const dropIndicator = connectionDrop && connectionDrag && !groupDrop
    ? connectionDropIndicator(blocks, connectionDrag.kind === 'group' ? [] : connectionDrag.ids, connectionDrop.id, connectionDrop.zone) : null;

  function startConnectionDrag(event: DragEvent, drag: ConnectionDrag) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(`application/x-earthql-${drag.kind}`, drag.kind === 'group' ? drag.id : JSON.stringify(drag.ids));
    setConnectionMenu(null);
    setConnectionDrag(drag);
  }

  function endConnectionDrag() {
    setConnectionDrag(null);
    setConnectionDrop(null);
  }

  const [testingConnection, setTestingConnection] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  const [filterFocusRequest, setFilterFocusRequest] = useState(0);
  useEffect(() => {
    if (!conn || !summary) return;
    function focusObjectFilter(event: globalThis.KeyboardEvent) {
      if (useApp.getState().screen !== 'workspace' || event.repeat || document.querySelector('[aria-modal="true"]') ||
        !matchesAccelerator(event, effectiveAccelerator('sidebar-filter-objects', sc.overrides))) return;
      event.preventDefault();
      onShow?.();
      setSection('items');
      setFilterFocusRequest((request) => request + 1);
    }
    window.addEventListener('keydown', focusObjectFilter);
    return () => window.removeEventListener('keydown', focusObjectFilter);
  }, [conn, summary, onShow, setSection, sc.overrides]);
  useEffect(() => {
    if (!filterFocusRequest) return;
    filterInput.current?.focus();
    filterInput.current?.select();
  }, [filterFocusRequest]);
  const [searchConnection, setSearchConnection] = useState<string | null>(null);
  const [schemaTool, setSchemaTool] = useState<string | null>(null);
  const [split, setSplit] = useState<{ sessionId: string; name?: string } | null>(null);
  const [connectionMenu, setConnectionMenu] = useState<ConnectionMenu | null>(null);
  const connectionMenuRef = useRef<HTMLDivElement>(null);
  const menuConnection = connectionMenu?.sessionId ? connections[connectionMenu.sessionId] : undefined;
  const menuSelection = connectionMenu?.sessionId ? connectionMenu.selectedIds?.filter((id) => connections[id]) ?? [] : [];
  const reconnectableSelection = menuSelection.filter((id) => !connecting[id]);
  const menuGroup = connectionMenu?.groupId ? tabConnectionGroups.find(({ id }) => id === connectionMenu.groupId) : undefined;
  const addableSelection = menuGroup ? selection.filter((id) => !menuGroup.sessionIds.includes(id)) : [];
  const menuTabGroup = connectionTabGroup(tabConnectionGroups, connectionMenu?.sessionId ?? null);

  const menuProfile = profiles.find(({ profile }) => profile.id === menuConnection?.profileId)?.profile;
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [savingAlertLevel, setSavingAlertLevel] = useState(false);

  useLayoutEffect(() => {
    const element = connectionMenuRef.current;
    if (!connectionMenu || !element) return;
    const left = connectionMenu.alignRight ? connectionMenu.x - element.offsetWidth : connectionMenu.x;
    element.style.left = `${Math.max(8, Math.min(left, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(connectionMenu.y, window.innerHeight - element.offsetHeight - 8))}px`;
    (element.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? element).focus();
  }, [connectionMenu]);

  useEffect(() => {
    if (!connectionMenu) return;
    const close = () => setConnectionMenu(null);
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || connectionMenuRef.current?.contains(event.target)) return;
      if (connectionMenu.trigger.contains(event.target)) return;
      close();
    };
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [connectionMenu]);

  async function changeAlertLevel(value: string) {
    if (!menuProfile || !isQueryAlertLevel(value) || savingAlertLevel) return;
    setSavingAlertLevel(true);
    try {
      const { profile } = await api.profiles.setQueryAlertLevel(menuProfile.id, value);
      useApp.setState((state) => ({
        profiles: state.profiles.map((entry) => entry.profile.id === profile.id && entry.profile.updatedAt <= profile.updatedAt
          ? { ...entry, profile } : entry),
      }));
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    } finally {
      setSavingAlertLevel(false);
    }
  }

  function openConnectionMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, sessionId: string, details = false, fromRail = false) {
    event.preventDefault();
    const trigger = event.currentTarget;
    const bounds = trigger.getBoundingClientRect();
    const alignRight = event.type === 'click' && !details;
    const x = 'clientX' in event ? event.clientX : 0;
    const y = 'clientY' in event ? event.clientY : 0;
    const anchored = details || alignRight || (x === 0 && y === 0);
    const selectedIds = fromRail && selection.includes(sessionId) && selection.length > 1 ? selection : undefined;
    if (fromRail && !selectedIds) {
      selectionAnchor.current = sessionId;
      setSelectedConnections([sessionId]);
    }
    setConnectionMenu((current) => {
      if ((alignRight || details) && current?.trigger === trigger) return null;
      return { sessionId, trigger, alignRight, details, selectedIds, x: alignRight ? bounds.right : anchored ? bounds.left : x,
        y: anchored ? bounds.bottom + 4 : y };
    });
  }

  function openGroupMenu(event: MouseEvent<HTMLButtonElement>, groupId: string) {
    event.preventDefault();
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    const anchored = event.type === 'click' || (event.clientX === 0 && event.clientY === 0);
    setConnectionMenu((current) => anchored && current?.trigger === trigger ? null : {
      groupId, trigger, alignRight: false,
      x: anchored ? rect.left : event.clientX, y: anchored ? rect.bottom + 4 : event.clientY,
    });
  }

  function navigateConnectionMenu(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      setConnectionMenu(null);
      connectionMenu?.trigger.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.findIndex((button) => button === document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }
  }

  async function reconnectConnection(sessionId: string) {
    setConnectionMenu(null);
    if (!await connect(sessionId)) {
      const state = useApp.getState();
      const error = state.connectErrors[sessionId];
      if (error) state.toast('error', error.message);
    }
  }

  async function testConnection(sessionId: string) {
    setTestingConnection(sessionId);
    try {
      const result = await api.connection.test(sessionId);
      if (result.ok) useApp.getState().toast('ok', `Connection test succeeded${result.serverVersion ? ` (${result.serverVersion})` : ''}.`);
      else useApp.getState().toast('error', result.error?.message ?? 'Connection test failed.');
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    } finally { setTestingConnection(null); }
  }

  return (
    <aside id="workspace-sidebar" hidden={hidden}
      className={`sidebar${showSwitcher ? ' sidebar-with-switcher' : ''}${expanded ? ' ai-expanded' : ''}`} style={{ width: sidebarWidth }}>
      <SidebarResizeHandle onCollapse={onCollapse} />
      <div className="sidebar-top drag">
        {!expanded && <>
          {titlebarControl}
          <span className="spacer" />
          <button type="button" className="btn small ghost no-drag" title="Connections" onClick={() => setScreen('connections')}>
            <span className="sidebar-chevron left" aria-hidden="true" /> <UiLabel>Connections</UiLabel>
          </button>
        </>}
      </div>

      <div className="sidebar-body">
        {showSwitcher && (
          <nav className="connection-switcher" aria-label="Open connections" ref={connectionListRef}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
                event.preventDefault();
                setSelectedConnections(visibleOrder);
              } else if (event.key === 'Escape' && selection.length) {
                event.preventDefault();
                setSelectedConnections([]);
                selectionAnchor.current = null;
              }
            }}
            onDragOver={(event) => {
              if (!connectionDrag) return;
              event.preventDefault();
              const list = connectionListRef.current;
              if (!list) return;
              const bounds = list.getBoundingClientRect();
              if (event.clientY < bounds.top + 28) list.scrollTop -= 12;
              else if (event.clientY > bounds.bottom - 28) list.scrollTop += 12;
              const target = railDropTarget(event, connectionDrag.kind);
              const valid = !!target && (connectionDrag.kind === 'group'
                ? connectionTabGroup(tabConnectionGroups, target.id)?.id !== connectionDrag.id
                : !connectionDrag.ids.includes(target.id) || connectionDrag.ids.length === 1 &&
                  !!target.outsideGroup && !!connectionTabGroup(tabConnectionGroups, target.id));
              event.dataTransfer.dropEffect = valid ? 'move' : 'none';
              setConnectionDrop(valid ? target : null);
            }}
            onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setConnectionDrop(null);
            }}
            onDrop={(event) => {
              if (!connectionDrag) return;
              event.preventDefault();
              const target = railDropTarget(event, connectionDrag.kind);
              if (target && connectionDrag.kind === 'group') moveConnectionGroup(connectionDrag.id, target.id, target.zone === 'after');
              else if (target && connectionDrag.kind === 'connection') moveConnection(connectionDrag.ids, target.id, target.zone, target.outsideGroup);
              endConnectionDrag();
            }}>
            <span className="connection-multi-count muted small" role="status">
              {selection.length > 1 ? `${selection.length} selected` : ''}
            </span>
            {blocks.map(({ groupId, ids }) => {
              const rows = ids.map((id) => {
                if (openingIdSet.has(id)) {
                  const profileId = workspaceUnavailable.find(({ sessionId }) => sessionId === id)?.profileId ?? id;
                  const profile = profiles.find(({ profile }) => profile.id === profileId)?.profile;
                  const name = profile?.name ?? connectionName(id);
                  return <div className="connection-switcher-item connection-switcher-opening" key={id} aria-busy="true"
                    style={{ '--env': profile?.env.color || 'var(--accent)' } as CSSProperties}>
                    {profile && <span aria-hidden="true"><DriverIcon driver={profile.driver} size={22} /></span>}
                    <span className="connection-switcher-name" role="status" aria-label={`Connecting to ${name}`}
                      title={`Connecting to ${name}`}>{name}</span>
                    <button type="button" className="btn icon ghost" aria-label={`Stop connecting to ${name}`}
                      title="Stop connecting" onClick={() => void stopConnecting(id)}>
                      <MaterialIcon name="stop" />
                    </button>
                  </div>;
                }
                const { profile, connection } = openById.get(id)!;
                const name = connectionName(id);
                const lost = connection.status === 'lost';
                const selected = selection.includes(id);
                const dropClass = connectionDrop && dropIndicator === id ? ` drop-${connectionDrop.zone}` : '';
                return (
                  <button
                    key={id}
                    data-connection-id={id}
                    className={`connection-switcher-item${selected ? ' multi-selected' : ''}${connectionDrag?.kind === 'connection' && connectionDrag.ids.includes(id) ? ' dragging' : ''}${dropClass}`}
                    style={{ '--env': profile.env.color || 'var(--accent)' } as CSSProperties}
                    type="button"
                    draggable
                    aria-label={name}
                    aria-pressed={id === activeProfileId}
                    aria-description={selected ? 'Selected for grouping' : undefined}
                    aria-busy={!!connecting[id]}
                    aria-haspopup="menu"
                    title={`${lost ? `${name} (connection lost)` : name} — Drag to reorder connections. Use ⌘-click or ⇧-click to select several.`}
                    onDragStart={(event) => {
                      if (!selected) {
                        setSelectedConnections([id]);
                        selectionAnchor.current = id;
                      }
                      startConnectionDrag(event, { kind: 'connection', ids: selected ? selection : [id] });
                    }}
                    onDragEnd={endConnectionDrag}
                    onClick={(event) => selectConnectionRow(id, event.metaKey || event.ctrlKey, event.shiftKey)}
                    onKeyDown={(event) => {
                      if (event.key === ' ') {
                        event.preventDefault();
                        if (!event.repeat) selectConnectionRow(id, true, event.shiftKey);
                      } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        openConnectionMenu(event, id, false, true);
                      }
                    }}
                    onContextMenu={(event) => openConnectionMenu(event, id, false, true)}
                  >
                    <span aria-hidden="true"><DriverIcon driver={profile.driver} size={22} /></span>
                    <span className="connection-switcher-name">{connection.scope?.name ?? name}</span>
                    {connection.scope && <span className="connection-switcher-source">{profile.name}</span>}
                    {lost && <span className="connection-switcher-status"><UiLabel>Connection lost</UiLabel></span>}
                  </button>
                );
              });
              if (!groupId || ids.length < 2) return rows;
              const dragging = connectionDrag?.kind === 'group' && connectionDrag.id === groupId;
              const dropClass = groupDrop && targetBlock?.groupId === groupId && connectionDrop ? ` drop-${connectionDrop.zone}` : '';
              return <div key={groupId} className={`connection-switcher-group${dragging ? ' dragging' : ''}${dropClass}`}
                role="group" aria-label="Connections sharing tabs">
                <button type="button" className="connection-group-drag-handle" draggable aria-label="Connection group actions"
                  aria-haspopup="menu" aria-expanded={connectionMenu?.groupId === groupId}
                  title="Drag to move the group. Right-click for group actions."
                  onClick={(event) => openGroupMenu(event, groupId)} onContextMenu={(event) => openGroupMenu(event, groupId)}
                  onDragStart={(event) => startConnectionDrag(event, { kind: 'group', id: groupId })} onDragEnd={endConnectionDrag}>
                  <MaterialIcon name="drag" size={12} />
                </button>
                {rows}
              </div>;
            })}
          </nav>
        )}

        <div className="sidebar-browser">
          <div className="sidebar-sections" role="tablist" aria-label="Sidebar">
            {(['items', 'queries', 'history'] as const).map((item) => (
              <button type="button" key={item} role="tab" id={`sidebar-tab-${item}`} aria-selected={section === item} aria-controls={`sidebar-panel-${item}`} tabIndex={section === item ? 0 : -1}
                onClick={() => setSection(item)} onKeyDown={(event) => {
                  const items = ['items', 'queries', 'history'] as const;
                  const index = items.indexOf(item);
                  const next = event.key === 'ArrowRight' ? (index + 1) % 3 : event.key === 'ArrowLeft' ? (index + 2) % 3 : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  setSection(items[next]);
                  document.getElementById(`sidebar-tab-${items[next]}`)?.focus();
                }}><UiLabel>{item === 'items' ? 'Items' : item === 'queries' ? 'Queries' : 'History'}</UiLabel></button>
            ))}
          </div>
          <div className="sidebar-section-content" role="tabpanel" id={`sidebar-panel-${section}`} aria-labelledby={`sidebar-tab-${section}`}>

          {summary && conn && activeProfileId && (
            <>
              <div className="sidebar-connection-header">
              <div className="row" style={{ padding: '2px 12px 6px' }} onContextMenu={(event) => openConnectionMenu(event, activeProfileId)}>
                <button type="button" className="sidebar-connection-trigger grow" aria-haspopup="dialog"
                  aria-expanded={connectionMenu?.details === true} onClick={(event) => openConnectionMenu(event, activeProfileId, true)}>
                  {!showSwitcher && !summary.profile.env.name && connecting[activeProfileId]
                    ? <span className="sidebar-reconnect-spinner" role="status" aria-label="Reconnecting"><Spinner /></span>
                    : <DriverIcon driver={summary.profile.driver} size={20} />}
                  <span className="sidebar-connection-title">
                    <b title={connectionName(activeProfileId)}>{connectionName(activeProfileId)}</b>
                    <EnvBadge env={summary.profile.env} busy={!!connecting[activeProfileId]} />
                  </span>
                  <span className="ctx-connection-chevron" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn icon ghost"
                  aria-label={text('sidebar.connectionActions')}
                  aria-haspopup="menu"
                  aria-expanded={connectionMenu?.alignRight === true && connectionMenu.sessionId === activeProfileId}
                  onClick={(event) => openConnectionMenu(event, activeProfileId)}
                >
                  <span aria-hidden="true">☰</span>
                </button>
              </div>
              {conn.status === 'lost' && (
                <div className="banner" style={{ margin: '0 8px 6px', borderRadius: 6 }}>
                  <span className="grow"><UiLabel>Connection lost.</UiLabel></span>
                  <button className="btn small" onClick={() => void reconnectConnection(activeProfileId)}>
                    <UiLabel>Reconnect</UiLabel>
                  </button>
                </div>
              )}
              </div>
              <div className="sidebar-items" hidden={section !== 'items'}>
              <div className="sidebar-filter">
                <input ref={filterInput} className="input" style={{ width: '100%' }} placeholder={text('sidebar.filterLoadedObjects')} aria-keyshortcuts={sc.aria('sidebar-filter-objects')} title={sc.hint('Filter tables and views', 'sidebar-filter-objects')} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <button className="btn small" disabled={conn.status !== 'connected'} onClick={() => setSearchConnection(activeProfileId)}><UiLabel>Search all…</UiLabel></button>
              </div>
              <div className="sidebar-item-panels">
              <TableTreeSelection key={activeProfileId} profileId={activeProfileId} filter={filter}
                renderFooter={(nodes, reveal) => <TableFavorites profileId={activeProfileId} filter={filter} draggedTreeNodes={nodes}
                  onReveal={(node) => { if (!node.name.toLowerCase().includes(filter.toLowerCase())) setFilter(''); reveal(node); }} />}>
                <TreeChildren key={activeProfileId} profileId={activeProfileId} parent={null} depth={0} filter={filter.toLowerCase()}
                  onSeparate={conn.status === 'connected' ? (name) => setSplit({ sessionId: activeProfileId, name }) : undefined} />
              </TableTreeSelection>
              </div>
              </div>
            </>
          )}
          <div id="sidebar-query-library" className="sidebar-library" hidden={section === 'items'}>
            {conn && activeProfileId && section !== 'items' && !activeSql && (
              <QueryLibrary key={activeProfileId} profileId={activeProfileId} mode={section === 'history' ? 'history' : 'saved'} version={0}
                saving={null} onSavingChange={() => {}} getText={() => ''} ctx={conn.defaultContext}
                onOpen={(sql, context) => newSqlTab(activeProfileId, sql, context)} onSaved={() => {}} />
            )}
          </div>
          {!conn && (
            <div className="state">
              <p><UiLabel>No open connection.</UiLabel></p>
              <button className="btn" onClick={() => setScreen('connections')}>
                <UiLabel>Open connections</UiLabel>
              </button>
            </div>
          )}
          </div>
        </div>
      </div>
      {connectionMenu?.details && menuConnection && menuProfile && (
        <div className="sidebar-connection-details" ref={connectionMenuRef} role="dialog" aria-label="Connection details"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setConnectionMenu(null);
              connectionMenu.trigger.focus();
            }
          }}>
          <div className="row sidebar-connection-details-title">
            <DriverIcon driver={menuProfile.driver} size={20} />
            <b>{connectionName(connectionMenu.sessionId)}</b>
            <EnvBadge env={menuProfile.env} />
          </div>
          <dl>
            <dt><UiLabel>Host</UiLabel></dt><dd>{menuProfile.host}{'port' in menuProfile ? `:${menuProfile.port}` : ''}</dd>
            <dt><UiLabel>Driver</UiLabel></dt><dd>{DRIVER_LABELS[menuProfile.driver]}</dd>
            <dt><UiLabel>Status</UiLabel></dt><dd><UiLabel>{menuConnection.status === 'connected' ? 'Connected (last known)' : 'Connection lost'}</UiLabel></dd>
            <dt><UiLabel>{menuProfile.driver === 'databricks' ? 'Catalog' : 'Database'}</UiLabel></dt>
            <dd>{menuConnection.defaultContext.database ?? menuConnection.defaultContext.catalog ?? '—'}</dd>
            {'user' in menuProfile && <><dt>User</dt><dd>{menuProfile.user}</dd></>}
            {'tls' in menuProfile && <><dt>TLS mode</dt><dd>{menuProfile.tls.mode}</dd></>}
          </dl>
          <label className="row">Theme<select className="select grow" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
            <option value="system"><UiLabel>Auto</UiLabel></option>
            {(['light', 'dark'] as const).map((group) => <optgroup key={group} label={group === 'light' ? 'Light themes' : 'Dark themes'}>
              {THEME_OPTIONS.filter((option) => option.group === group).map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </optgroup>)}
          </select></label>
          <label className="row sidebar-connection-alert-level"><UiLabel>Alert level</UiLabel>
            <select className="select grow" title="Query alert level for this connection" value={queryAlertLevel(menuProfile)}
              disabled={savingAlertLevel} onChange={(event) => void changeAlertLevel(event.target.value)}>
              {QUERY_ALERT_OPTIONS.map(({ value, label }) => <option key={value} value={value}><UiLabel>{label}</UiLabel></option>)}
            </select>
          </label>
          <div className="row sidebar-connection-details-actions">
            <button type="button" className="btn" onClick={() => { setConnectionMenu(null); void disconnect(connectionMenu.sessionId); }}><UiLabel>Disconnect</UiLabel></button>
            <span className="spacer" />
            <button type="button" className="btn" disabled={!!connecting[connectionMenu.sessionId]} onClick={() => void reconnectConnection(connectionMenu.sessionId)}><UiLabel>Reconnect</UiLabel></button>
            <button type="button" className="btn" disabled={!!testingConnection} title="Open a separate test connection; the current session is not changed."
              onClick={() => void testConnection(connectionMenu.sessionId)}>{testingConnection === connectionMenu.sessionId ? 'Testing…' : 'Test connection'}</button>
            <button type="button" className="btn" onClick={() => {
              useApp.setState({ editProfileId: menuProfile.id });
              setScreen('connections');
            }}><UiLabel>Edit</UiLabel></button>
          </div>
        </div>
      )}
      {menuGroup && connectionMenu && (
        <div className="conn-context-menu sidebar-connection-menu sidebar-connection-group-menu" ref={connectionMenuRef} role="menu"
          aria-label="Connection group actions" onKeyDown={navigateConnectionMenu}>
          <ContextMenuItem icon="removeGroup" label="Remove All from Group" onClick={() => {
            const first = menuGroup.sessionIds.find((id) => openById.has(id));
            setConnectionMenu(null);
            ungroupConnections(menuGroup.id);
            if (first) focusConnectionRow(first);
          }} />
          {addableSelection.length > 0 && <ContextMenuItem icon="addGroup" label="Add Selected Connections to Group" onClick={() => {
            const target = menuGroup.sessionIds.findLast((id) => openById.has(id));
            connectionMenu.trigger.focus();
            setConnectionMenu(null);
            if (target) moveConnection(addableSelection, target, 'group');
          }} />}
          <ContextMenuItem icon="addGroup" label="Add All Other Open Connections"
            disabled={!openConnections.some(({ id }) => !menuGroup.sessionIds.includes(id))} onClick={() => {
              connectionMenu.trigger.focus();
              setConnectionMenu(null);
              addOtherOpenConnectionsToGroup(menuGroup.id);
            }} />
        </div>
      )}
      {connectionMenu?.sessionId && connectionMenu.selectedIds && menuConnection && (
        <div className="conn-context-menu sidebar-connection-menu sidebar-connection-group-menu" ref={connectionMenuRef} role="menu"
          aria-label="Selected connection actions" tabIndex={-1} onKeyDown={navigateConnectionMenu}>
          <ContextMenuItem icon="addGroup" label="Group Selected Connections"
            disabled={!canGroupConnections(tabConnectionGroups, connectionMenu.selectedIds)} onClick={() => {
              if (connectionMenu.selectedIds) groupSelectedConnections(connectionMenu.selectedIds);
              setConnectionMenu(null);
              focusConnectionRow(connectionMenu.sessionId);
            }} />
          <div className="conn-menu-separator" role="separator" />
          <ContextMenuItem icon="refresh" label={`Reconnect (${menuSelection.length})`}
            disabled={!reconnectableSelection.length} onClick={() => {
              for (const id of reconnectableSelection) void reconnectConnection(id);
            }} />
          <ContextMenuItem icon="disconnect" label={`Close Connection (${menuSelection.length})`} destructive
            disabled={!menuSelection.length || reconnectableSelection.length !== menuSelection.length} onClick={() => {
              setConnectionMenu(null);
              void disconnect(menuSelection);
            }} />
        </div>
      )}
      {connectionMenu?.sessionId && !connectionMenu.details && !connectionMenu.selectedIds && menuConnection && (
        <div className="conn-context-menu sidebar-connection-menu sidebar-connection-group-menu" ref={connectionMenuRef} role="menu"
          aria-label="Open connection actions" onKeyDown={navigateConnectionMenu}>
          <ContextMenuItem icon="sql" label="New SQL Query" shortcut="new-sql-tab" onClick={() => {
            setConnectionMenu(null);
            newSqlTab(connectionMenu.sessionId);
          }} />
          {menuTabGroup && <ContextMenuItem icon="removeGroup" label="Separate from Group" onClick={() => {
            separateConnection(connectionMenu.sessionId);
            setConnectionMenu(null);
          }} />}
          <ContextMenuItem icon="connection" label="Open Separate Connection…" disabled={menuConnection.status !== 'connected'} onClick={() => {
            setSplit({ sessionId: connectionMenu.sessionId });
            setConnectionMenu(null);
          }} />
          <ContextMenuItem icon="diagram" label="ER Diagram…" disabled={menuConnection.status !== 'connected'} onClick={() => {
            setSchemaTool(connectionMenu.sessionId);
            setConnectionMenu(null);
          }} />
          <ContextMenuItem icon="refresh" label="Reconnect" disabled={!!connecting[connectionMenu.sessionId]}
            onClick={() => void reconnectConnection(connectionMenu.sessionId)} />
          <ContextMenuItem icon="disconnect" label="Close Connection" destructive disabled={!!connecting[connectionMenu.sessionId]} onClick={() => {
            setConnectionMenu(null);
            void disconnect(connectionMenu.sessionId);
          }} />
        </div>
      )}
      {split && <SplitConnectionDialog sessionId={split.sessionId} initialName={split.name} onClose={() => setSplit(null)} />}
      {searchConnection && connections[searchConnection] && <ObjectSearch key={searchConnection} profileId={searchConnection}
        scope={connections[searchConnection].scope} onClose={() => setSearchConnection(null)} />}
      {schemaTool && connections[schemaTool] && <SchemaTools profileId={schemaTool} onClose={() => setSchemaTool(null)} />}
    </aside>
  );
}

export function TableFavorites({ profileId, filter, draggedTreeNodes = null, onReveal }: {
  profileId: string; filter: string; draggedTreeNodes?: TreeNode[] | null; onReveal?: (node: TreeNode) => void;
}) {
  const connection = useApp((s) => s.connections[profileId]);
  const bookmarkText = useAppMessage();
  const favorites = useApp((s) => s.tableFavorites);
  const openTab = useApp((s) => s.openTab);
  const setTableFavorites = useApp((s) => s.setTableFavorites);
  const save = useApp((s) => s.saveTableFavorites);
  const savedHeight = useApp((s) => s.favoritesHeight);
  const setFavoritesHeight = useApp((s) => s.setFavoritesHeight);
  const savedProfileId = connection?.profileId ?? profileId;
  const expanded = useApp((s) => s.bookmarksExpanded[savedProfileId] ?? true);
  const setBookmarksExpanded = useApp((s) => s.setBookmarksExpanded);
  const setExpanded = (value: boolean) => setBookmarksExpanded(savedProfileId, value);
  const [height, setHeight] = useState(savedHeight);
  const panel = useRef<HTMLElement>(null);
  const resize = useRef<{ y: number; height: number; value: number } | null>(null);
  const [editing, setEditing] = useState<{ id?: string; name: string; sourceKeys?: string[] } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: FavoriteEntry | null; selected: TableFavorite[]; trigger: HTMLElement } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [dragged, setDragged] = useState<{ entry: FavoriteEntry; keys: string[] } | null>(null);
  const [drop, setDrop] = useState<{ key: string | null; position: 'before' | 'after' | 'inside' | 'root' } | null>(null);
  const visible = favorites.filter((favorite): favorite is TableFavorite => favorite.kind !== 'folder' && favorite.profileId === savedProfileId
    && (!connection?.scope || favorite.path[connection.scope.kind] === connection.scope.name)
    && describePath(favorite.path).toLowerCase().includes(filter.toLowerCase()));
  const roots = favorites.filter((entry) => entry.profileId === savedProfileId
    && (entry.kind === 'folder' || !entry.folderId && visible.includes(entry)));
  const displayed = roots.flatMap((entry) => entry.kind === 'folder'
    ? (!entry.collapsed || !!filter ? visible.filter((item) => item.folderId === entry.id) : []) : [entry]);
  const selectedItems = displayed.filter((item) => selected.includes(favoriteEntryKey(item)));

  useEffect(() => {
    if (!draggedTreeNodes && !dragged) setDrop(null);
  }, [draggedTreeNodes, dragged]);

  function isTreeDrag(event: DragEvent<HTMLElement>) {
    return !!draggedTreeNodes?.length && event.dataTransfer.types.includes(TABLE_NODES_DRAG_TYPE);
  }

  function treeDrop(event: DragEvent<HTMLElement>, targetKey: string | null, position: 'before' | 'after' | 'inside' | 'root') {
    if (!isTreeDrag(event) || !draggedTreeNodes) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      const current = useApp.getState().tableFavorites;
      const next = addTreeNodesToBookmarks(current, savedProfileId, draggedTreeNodes, targetKey, position);
      const opened = position === 'inside'
        ? next.map((entry) => entry.kind === 'folder' && favoriteEntryKey(entry) === targetKey ? { ...entry, collapsed: false } : entry)
        : next;
      if (save(opened)) setExpanded(true);
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    }
    setDrop(null);
  }

  function selectFavorite(favorite: TableFavorite, toggle: boolean, range: boolean) {
    const next = selectFavoriteKeys(selected, displayed, anchor.current, favorite, toggle, range);
    setSelected(next.selected);
    anchor.current = next.anchor;
  }

  function saveEdit() {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) { setEditError('Enter a folder name.'); return; }
    const entries = useApp.getState().tableFavorites;
    if (editing.id && !entries.some((entry) => entry.kind === 'folder' && entry.id === editing.id && entry.profileId === savedProfileId)) {
      setEditError('Bookmark folder no longer exists.');
      return;
    }
    try {
      const next = editing.id
        ? entries.map((entry) => entry.kind === 'folder' && entry.id === editing.id && entry.profileId === savedProfileId ? { ...entry, name } : entry)
        : createFavoriteFolder(entries, { kind: 'folder', profileId: savedProfileId, id: uid(), name, collapsed: false }, editing.sourceKeys);
      if (save(next)) setEditing(null);
    } catch (error) {
      setEditError(errorInfo(error).message);
    }
  }

  function openEditor(id?: string, name = '', sourceKeys?: string[]) {
    setMenu(null);
    setEditError(null);
    setExpanded(true);
    setEditing({ id, name, sourceKeys });
  }

  function openMenu(event: MouseEvent<HTMLElement>, entry: FavoriteEntry | null) {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget.querySelector<HTMLElement>('button') ?? event.currentTarget;
    trigger.focus();
    const items = entry && entry.kind !== 'folder'
      ? selectedItems.some((item) => favoriteEntryKey(item) === favoriteEntryKey(entry)) ? selectedItems : [entry] : [];
    if (entry && entry.kind !== 'folder' && items.length === 1 && favoriteEntryKey(items[0]) === favoriteEntryKey(entry)) {
      setSelected([favoriteEntryKey(entry)]);
      anchor.current = favoriteEntryKey(entry);
    }
    setMenu({ x: event.clientX, y: event.clientY, entry, selected: items, trigger });
  }

  function moveFromMenu(sources: TableFavorite[], folder?: FavoriteFolder) {
    setMenu(null);
    try {
      const entries = useApp.getState().tableFavorites;
      const keys = sources.filter((source) => folder || source.folderId).map(favoriteEntryKey);
      const moved = moveFavoriteEntries(entries, keys, folder ? favoriteEntryKey(folder) : null, folder ? 'inside' : 'root');
      save(folder ? moved.map((entry) => entry.kind === 'folder' && favoriteEntryKey(entry) === favoriteEntryKey(folder)
        ? { ...entry, collapsed: false } : entry) : moved);
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    }
  }

  function positionFor(event: DragEvent<HTMLElement>, target: FavoriteEntry): 'before' | 'after' | 'inside' | null {
    if (!dragged || dragged.keys.includes(favoriteEntryKey(target))) return null;
    if (dragged.entry.kind !== 'folder' && target.kind === 'folder') return 'inside';
    if (dragged.entry.kind === 'folder' && target.kind !== 'folder' && target.folderId) return null;
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
  }

  function finishDrop(targetKey: string | null, position: 'before' | 'after' | 'inside' | 'root') {
    if (!dragged) return;
    try {
      const current = useApp.getState().tableFavorites;
      const next = dragged.entry.kind === 'folder'
        ? moveFavoriteEntry(current, dragged.keys[0], targetKey, position)
        : moveFavoriteEntries(current, dragged.keys, targetKey, position);
      if (next !== current) save(next);
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    }
    setDragged(null);
    setDrop(null);
  }

  function dragProps(entry: FavoriteEntry) {
    const key = favoriteEntryKey(entry);
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', key);
        const keys = entry.kind !== 'folder' && selectedItems.some((item) => favoriteEntryKey(item) === key)
          ? selectedItems.map(favoriteEntryKey) : [key];
        if (entry.kind !== 'folder' && !selectedItems.some((item) => favoriteEntryKey(item) === key)) {
          setSelected([key]); anchor.current = key;
        }
        setDragged({ entry, keys });
      },
      onDragEnd: () => { setDragged(null); setDrop(null); },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (isTreeDrag(event)) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
          const bounds = event.currentTarget.getBoundingClientRect();
          const position = entry.kind === 'folder' ? 'inside' : event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
          setDrop({ key, position });
          return;
        }
        const position = positionFor(event, entry);
        if (!position) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDrop({ key, position });
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((current) => current?.key === key ? null : current);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (isTreeDrag(event)) {
          const bounds = event.currentTarget.getBoundingClientRect();
          treeDrop(event, key, entry.kind === 'folder' ? 'inside' : event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after');
          return;
        }
        const position = positionFor(event, entry);
        if (!position) return;
        event.preventDefault();
        event.stopPropagation();
        finishDrop(key, position);
      },
    };
  }

  function rowClass(entry: FavoriteEntry) {
    const key = favoriteEntryKey(entry);
    return `${dragged?.keys.includes(key) ? ' dragging' : ''}${drop?.key === key ? ` drop-${drop.position}` : ''}`;
  }

  function renderFavorite(favorite: TableFavorite) {
    const path = describePath(favorite.path);
    const node: TreeNode = { kind: favorite.kind, name: favorite.path.name, path: favorite.path, hasChildren: false };
    return <div className={`table-favorite${selected.some((key) => key === favoriteEntryKey(favorite)) ? ' selected' : ''}${rowClass(favorite)}`} key={favoriteEntryKey(favorite)} {...dragProps(favorite)}
      onContextMenu={(event) => openMenu(event, favorite)}>
      <button type="button" className="table-favorite-open" title={`${path} — Drag to reorder`} aria-pressed={selectedItems.includes(favorite)}
        onClick={(event) => {
          const toggle = event.metaKey || event.ctrlKey;
          selectFavorite(favorite, toggle, event.shiftKey);
          if (!toggle && !event.shiftKey) {
            openTab({ kind: 'table', profileId, object: favorite.path, objectKind: favorite.kind, initialView: 'data' });
            onReveal?.(node);
          }
        }}>
        <ObjectIcon kind={favorite.kind} />
        <span><span className="table-favorite-name">{favorite.path.name}</span><span className="table-favorite-path">{path}</span></span>
      </button>
      <button type="button" className="table-favorite-remove" aria-label={`Remove ${path} from bookmarks`}
        title="Remove from Bookmarks" onClick={() => setTableFavorites(savedProfileId, [node], false)}>×</button>
    </div>;
  }

  function renderFolder(folder: FavoriteFolder) {
    const children = visible.filter((favorite) => favorite.folderId === folder.id);
    const isOpen = !folder.collapsed || !!filter;
    return <div key={favoriteEntryKey(folder)}>
      <div className={`table-favorite-folder${rowClass(folder)}`} {...dragProps(folder)} onContextMenu={(event) => openMenu(event, folder)}>
        <button type="button" className="table-favorite-folder-toggle" aria-expanded={isOpen} title={`${folder.name} — Drag to reorder or drop a bookmark here`}
          onClick={() => {
            const entries = useApp.getState().tableFavorites;
            save(entries.map((entry) => entry.kind === 'folder' && entry.profileId === savedProfileId && entry.id === folder.id
              ? { ...entry, collapsed: !entry.collapsed } : entry));
          }}>
          <span className={`chev${isOpen ? ' open' : ''}`} aria-hidden="true">▶</span>
          <ObjectIcon kind="catalog" /><span className="table-favorite-name">{folder.name}</span>
        </button>
        <button type="button" className="table-favorite-remove" aria-label={`Rename folder ${folder.name}`} title="Rename folder"
          onClick={() => openEditor(folder.id, folder.name)}>✎</button>
        <button type="button" className="table-favorite-remove" aria-label={`Remove folder ${folder.name}`} title="Remove folder (bookmarks move to the top level)"
          onClick={() => {
            try { save(removeFavoriteFolder(useApp.getState().tableFavorites, savedProfileId, folder.id)); }
            catch (error) { useApp.getState().toast('error', errorInfo(error).message); }
          }}>×</button>
      </div>
      {isOpen && <div className="table-favorite-folder-children">{children.map(renderFavorite)}</div>}
    </div>;
  }

  return (
    <section ref={panel} className="table-favorites" style={{ height: expanded ? height : undefined }} aria-label="Bookmarked tables and views"
      onDragOver={(event) => {
        if (!isTreeDrag(event)) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDrop({ key: null, position: 'root' });
      }}
      onDrop={(event) => treeDrop(event, null, 'root')}
      onContextMenu={(event) => {
      if (!(event.target as HTMLElement).closest('.modal, [role="menu"]')) openMenu(event, null);
    }}>
      {expanded && <div className="favorites-resize-handle" role="separator" aria-label="Resize bookmarks" aria-orientation="horizontal"
        onPointerDown={(event) => {
          if (event.button !== 0 || !panel.current) return;
          event.preventDefault();
          const current = panel.current.getBoundingClientRect().height;
          resize.current = { y: event.clientY, height: current, value: current };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!resize.current || !panel.current?.parentElement) return;
          const maximum = Math.max(64, panel.current.parentElement.clientHeight - 80);
          const next = Math.max(64, Math.min(maximum, resize.current.height - event.clientY + resize.current.y));
          resize.current.value = next;
          setHeight(next);
        }}
        onPointerUp={(event) => {
          if (resize.current) setFavoritesHeight(resize.current.value);
          resize.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { resize.current = null; setHeight(savedHeight); }}
        onLostPointerCapture={() => { resize.current = null; }}
      />}
      <div className={`table-favorites-header${drop?.position === 'root' ? ' drop-inside' : ''}`}
        onDragOver={(event) => {
          if (isTreeDrag(event)) {
            event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; setDrop({ key: null, position: 'root' }); return;
          }
          if (!dragged || dragged.entry.kind === 'folder') return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDrop({ key: null, position: 'root' });
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((current) => current?.position === 'root' ? null : current);
        }}
        onDrop={(event) => {
          if (isTreeDrag(event)) { treeDrop(event, null, 'root'); return; }
          if (!dragged || dragged.entry.kind === 'folder') return;
          event.preventDefault(); finishDrop(null, 'root');
        }}>
        <button type="button" className="table-favorites-heading" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          title={bookmarkText('sidebar.dropABookmarkHereToMoveItTo')}>
          <span className={`chev${expanded ? ' open' : ''}`} aria-hidden="true">▶</span>
          <UiLabel>Bookmarks</UiLabel> <span className="table-favorites-count">{visible.length}</span>
        </button>
        <button type="button" className="table-favorite-remove table-favorite-new-folder" aria-label="New bookmarks folder" data-tooltip="+ New Folder..."
          onClick={() => openEditor()}>＋</button>
      </div>
      {expanded && (roots.length ? <div className="table-favorites-list" onDragOver={(event) => {
        if (!dragged) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientY < bounds.top + 24) event.currentTarget.scrollTop -= 12;
        else if (event.clientY > bounds.bottom - 24) event.currentTarget.scrollTop += 12;
      }}>{roots.map((entry) => entry.kind === 'folder' ? renderFolder(entry) : renderFavorite(entry))}</div>
        : <div className="table-favorites-empty">{filter ? 'No matching bookmarks' : 'Right-click a table or view to add it.'}</div>)}
      {menu && <TableTreeContextMenu position={menu} label="Bookmarks actions" width={220}
        onClose={() => setMenu(null)} onEscape={() => menu.trigger.focus()}>
        <FavoriteContextMenu entry={menu.entry} selected={menu.selected} folders={favorites.filter((entry): entry is FavoriteFolder => entry.kind === 'folder' && entry.profileId === savedProfileId)}
          onCreate={() => openEditor()}
          onRename={(folder) => openEditor(folder.id, folder.name)}
          onDelete={(folder) => {
            setMenu(null);
            try { save(removeFavoriteFolder(useApp.getState().tableFavorites, savedProfileId, folder.id)); }
            catch (error) { useApp.getState().toast('error', errorInfo(error).message); }
          }}
          onMove={moveFromMenu}
          onMoveNew={(items) => openEditor(undefined, '', items.map(favoriteEntryKey))} />
      </TableTreeContextMenu>}
      {editing && <Modal title={editing.id ? 'Rename Folder' : 'New Folder'} narrow onClose={() => setEditing(null)}>
        <form onSubmit={(event) => { event.preventDefault(); saveEdit(); }}>
          <label><UiLabel>Folder name</UiLabel><input className="input" style={{ width: '100%', marginTop: 6 }} autoFocus value={editing.name}
            onChange={(event) => { setEditing({ ...editing, name: event.target.value }); setEditError(null); }} /></label>
          {editError && <p className="err" role="alert"><UiLabel>{editError}</UiLabel></p>}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
            <button type="button" className="btn" onClick={() => setEditing(null)}><UiLabel>Cancel</UiLabel></button>
            <button type="submit" className="btn primary"><UiLabel>{editing.id ? 'Save' : 'Create'}</UiLabel></button>
          </div>
        </form>
      </Modal>}
    </section>
  );
}

export function FavoriteContextMenu({ entry, selected, folders, onCreate, onRename, onDelete, onMove, onMoveNew }: {
  entry: FavoriteEntry | null; selected: TableFavorite[]; folders: FavoriteFolder[]; onCreate(): void; onRename(folder: FavoriteFolder): void;
  onDelete(folder: FavoriteFolder): void; onMove(favorites: TableFavorite[], folder?: FavoriteFolder): void; onMoveNew(favorites: TableFavorite[]): void;
}) {
  return <>
    <button type="button" role="menuitem" onClick={onCreate}>Create Folder</button>
    {entry?.kind === 'folder' && <>
      <button type="button" role="menuitem" onClick={() => onRename(entry)}>Rename Folder</button>
      <button type="button" role="menuitem" onClick={() => onDelete(entry)}><UiLabel>Delete Folder</UiLabel></button>
    </>}
    {entry && entry.kind !== 'folder' && <>
      <ContextSubmenu label="Move to">
        {folders.map((folder) => <button type="button" role="menuitem" key={favoriteEntryKey(folder)}
          disabled={selected.every((item) => item.folderId === folder.id)} onClick={() => onMove(selected, folder)}>{folder.name}</button>)}
        {folders.length > 0 && <div className="conn-menu-separator" role="separator" />}
        <button type="button" role="menuitem" onClick={() => onMoveNew(selected)}>New Folder...</button>
      </ContextSubmenu>
      <button type="button" role="menuitem" disabled={!selected.some((item) => item.folderId)} onClick={() => onMove(selected)}>Remove from Folder</button>
    </>}
  </>;
}

function SplitConnectionDialog({ sessionId, initialName, onClose }: { sessionId: string; initialName?: string; onClose: () => void }) {
  const kind = useApp((s) => s.connections[sessionId]?.capabilities.hierarchy[0]);
  const defaultName = useApp((s) => kind === 'catalog' ? s.connections[sessionId]?.defaultContext.catalog : s.connections[sessionId]?.defaultContext.database);
  const openSeparate = useApp((s) => s.openSeparate);
  const [names, setNames] = useState<string[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const label = kind === 'catalog' ? 'Catalog' : 'Database';

  useEffect(() => {
    let alive = true;
    api.meta.children(sessionId, null).then((nodes) => {
      if (!alive) return;
      const choices = nodes.filter((node) => node.kind === kind).map((node) => node.name);
      setNames(choices);
      setName(initialName && choices.includes(initialName) ? initialName : choices.find((choice) => choice !== defaultName) ?? choices[0] ?? '');
    }).catch((e) => { if (alive) { setNames([]); setError(errorInfo(e)); } });
    return () => { alive = false; };
  }, [sessionId, kind, initialName, defaultName]);

  return (
    <Modal title="Open Separate Connection" narrow onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (!name || busy) return;
        setBusy(true);
        setError(null);
        try { await openSeparate(sessionId, name); onClose(); }
        catch (e) { setError(errorInfo(e)); }
        finally { setBusy(false); }
      }}>
        {!names ? <Spinner /> : names.length ? (
          <label>
            {label}
            <select className="select" style={{ width: '100%', marginTop: 4 }} value={name} disabled={busy} onChange={(event) => setName(event.target.value)}>
              {names.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
            </select>
          </label>
        ) : !error && <p className="muted">No {label.toLowerCase()} is visible to this connection.</p>}
        {error && <ErrorView error={error} compact />}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn" disabled={busy} onClick={onClose}><UiLabel>Cancel</UiLabel></button>
          <button type="submit" className="btn primary" disabled={!name || busy} aria-busy={busy}>{busy ? <Spinner /> : 'Open Connection'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Each reconnect replaces the session object, so metadata from the old session is discarded.
const treeCache = new WeakMap<object, Map<string, {
  revision: number;
  request: Promise<TreeNode[]>;
  nodes?: TreeNode[];
}>>();

function TreeChildren({ profileId, parent, depth, filter, onSeparate }: { profileId: string; parent: TreeNode | null; depth: number; filter: string; onSeparate?: (name: string) => void }) {
  const selection = useTableTreeSelection();
  const key = containerKey(profileId, parent ? nodePathAsContainer(parent) : {});
  const refresh = useApp((s) => s.treeRefresh[key] ?? 0);
  const connection = useApp((s) => s.connections[profileId]);
  const scope = parent ? undefined : connection?.scope;
  const pinProfileId = useApp((s) => s.connections[profileId]?.profileId ?? profileId);
  const pinnedTables = useApp((s) => s.pinnedTables);
  const defaultDatabase = useApp((s) => s.connections[profileId]?.defaultContext.database);
  const [showOtherDatabases, setShowOtherDatabases] = useState(false);
  const cached = connection && treeCache.get(connection)?.get(key);
  const [nodes, setNodes] = useState<TreeNode[] | null>(() => cached?.revision === refresh ? cached.nodes ?? null : null);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const target = selection.reveal?.node;
    if (!target || !target.path.name || (parent && !treeNodeIsAncestor(parent, { ...target.path, name: target.path.name }))) return;
    if (!parent && target.path.database && target.path.database !== defaultDatabase) setShowOtherDatabases(true);
    if (error) { selection.finishReveal(null, undefined, error.message); return; }
    if (!nodes) return;
    const path = { ...target.path, name: target.path.name };
    if (!nodes.some((node) => node.hasChildren ? treeNodeIsAncestor(node, path) : treeNodeKey(node) === treeNodeKey(target))) {
      selection.finishReveal(null);
    }
  }, [selection.reveal, nodes, error, parent, defaultDatabase]);

  useEffect(() => {
    if (!connection) return;
    let entries = treeCache.get(connection);
    if (!entries) {
      entries = new Map();
      treeCache.set(connection, entries);
    }
    let entry = entries.get(key);
    if (!entry || entry.revision !== refresh) {
      const request = api.meta.children(profileId, parent).then((children) =>
        scope ? children.filter((node) => node.kind === scope.kind && node.name === scope.name) : children,
      );
      const pending = { revision: refresh, request, nodes: undefined as TreeNode[] | undefined };
      const cache = entries;
      cache.set(key, pending);
      void request.then((children) => { pending.nodes = children; }, () => {
        if (cache.get(key) === pending) cache.delete(key);
      });
      entry = pending;
    }
    let current = true;
    setError(null);
    if (entry.nodes) setNodes(entry.nodes);
    else void entry.request.then(
      (children) => { if (current) setNodes(children); },
      (failure) => {
        if (!current) return;
        const info = errorInfo(failure);
        noteError(profileId, info);
        setError(info);
        setNodes([]);
      },
    );
    return () => { current = false; };
  }, [connection, key, refresh, profileId, parent, scope, retry]);

  const pad = 6 + depth * 14;
  if (nodes === null)
    return (
      <div className="tree-msg row" style={{ paddingLeft: pad + 18 }}>
        <Spinner /> <UiLabel>Loading…</UiLabel>
      </div>
    );
  if (error)
    return (
      <div className="tree-msg err" style={{ paddingLeft: pad + 18 }} title={error.message}>
        {categoryTitle(error.category)}: {error.message.split('\n')[0]}
        <div>
          <button className="btn small" style={{ marginTop: 4 }} onClick={() => setRetry((value) => value + 1)}>
            Retry
          </button>
        </div>
      </div>
    );
  const hierarchy = connection?.capabilities.hierarchy ?? [];
  const leafParent = parent?.kind === 'schema' || (parent?.kind === 'database' && hierarchy[1] === 'table');
  const containers = new Set(nodes.filter((node) => !node.hasChildren).map((node) => tableGroupContainer(node.path)));
  if (leafParent || (!parent && hierarchy[0] === 'table')) {
    containers.add(tableGroupContainer(parent ? nodePathAsContainer(parent) : connection?.defaultContext ?? {}));
  }
  const scopedGroups = selection.groups.filter((group) => containers.has(group.container));
  if (nodes.length === 0 && scopedGroups.length === 0) {
    const what = leafParent ? 'No tables or views (or none visible to this account)' : parent ? 'No schemas visible' : 'Nothing visible to this account';
    return (
      <div className="tree-msg" style={{ paddingLeft: pad + 18 }}>
        {what}
      </div>
    );
  }
  const hasOtherDatabases = !parent && !!defaultDatabase
    && nodes.some((node) => node.kind === 'database' && node.name === defaultDatabase)
    && nodes.some((node) => node.kind === 'database' && node.name !== defaultDatabase);
  const visible = hasOtherDatabases && !showOtherDatabases
    ? nodes.filter((node) => node.kind !== 'database' || node.name === defaultDatabase)
    : nodes;
  const shown = filter ? visible.filter((node) => node.hasChildren || node.name.toLowerCase().includes(filter)) : visible;
  const ordered = pinnedTables.length
    ? [...shown].sort((a, b) => Number(!pinnedTables.includes(pinnedTableKey(pinProfileId, a))) - Number(!pinnedTables.includes(pinnedTableKey(pinProfileId, b))))
    : shown;
  const groups = scopedGroups.filter((group) => !filter || ordered.some((node) => group.nodeKeys.includes(treeNodeKey(node))));
  const grouped = new Set(groups.flatMap((group) => group.nodeKeys));
  return (
    <>
      {groups.map((group) => <TableGroupBranch key={group.id} group={group} depth={depth} filter={filter}>
        {ordered.filter((node) => !node.hasChildren && group.nodeKeys.includes(treeNodeKey(node))).map((node) =>
          <TreeItem key={treeNodeKey(node)} profileId={profileId} node={node} depth={depth + 1} filter={filter} onSeparate={onSeparate} />)}
      </TableGroupBranch>)}
      <UngroupedTableDropArea containers={containers} depth={depth}>
        {ordered.filter((node) => node.hasChildren || !grouped.has(treeNodeKey(node))).map((n) => (
          <TreeItem key={n.kind + n.name} profileId={profileId} node={n} depth={depth} filter={filter} onSeparate={onSeparate} />
        ))}
      </UngroupedTableDropArea>
      {hasOtherDatabases && (
        <button type="button" className="btn small ghost" style={{ margin: '6px 10px' }}
          aria-expanded={showOtherDatabases} onClick={() => setShowOtherDatabases((show) => !show)}>
          <UiLabel>{showOtherDatabases ? 'Hide other databases' : 'Show other databases'}</UiLabel>
        </button>
      )}
    </>
  );
}

export function TableGroupBranch({ group, depth, filter, children }: {
  group: TableGroup; depth: number; filter: string; children: ReactNode;
}) {
  const selection = useTableTreeSelection();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const [dropAfter, setDropAfter] = useState<boolean | null>(null);
  const [dropNodes, setDropNodes] = useState(false);
  const source = selection.groups.find((item) => item.id === selection.draggedGroup);
  const canDrop = !!source && source.id !== group.id && source.profileId === group.profileId && source.container === group.container;
  const canDropNodes = canDropTableNodes(selection.draggedNodes, new Set([group.container]));
  useEffect(() => { setDropAfter(null); setDropNodes(false); }, [selection.draggedGroup, selection.draggedNodes]);
  useEffect(() => {
    if (group.collapsed && selection.reveal && group.nodeKeys.includes(treeNodeKey(selection.reveal.node)) &&
      !selection.collapseGroups(false, group.id)) selection.finishReveal(null, undefined, 'Could not expand the table group.');
  }, [selection.reveal, group.id, group.collapsed, group.nodeKeys]);
  const expanded = !group.collapsed || !!filter;
  return <div role="treeitem" aria-level={depth + 1} aria-expanded={expanded} aria-label={group.name}
    style={{
      opacity: selection.draggedGroup === group.id ? 0.45 : undefined,
      boxShadow: canDropNodes && dropNodes ? 'inset 0 0 0 2px var(--accent)'
        : canDrop && dropAfter !== null ? `inset 0 ${dropAfter ? '-2' : '2'}px 0 var(--accent)` : undefined,
    }}
    onDragOver={(event) => {
      if (canDropNodes && event.dataTransfer.types.includes(TABLE_NODES_DRAG_TYPE)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropNodes(true);
        return;
      }
      if (!canDrop || !header.current || !event.dataTransfer.types.includes(TABLE_GROUP_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const bounds = header.current.getBoundingClientRect();
      setDropAfter(event.clientY > bounds.top + bounds.height / 2);
    }}
    onDragLeave={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setDropAfter(null); setDropNodes(false); }
    }}
    onDrop={(event) => {
      if (canDropNodes && selection.draggedNodes
        && event.dataTransfer.getData(TABLE_NODES_DRAG_TYPE) === tableNodesDragData(selection.draggedNodes)) {
        event.preventDefault();
        event.stopPropagation();
        selection.assignGroup(selection.draggedNodes, group.id);
        selection.setDraggedNodes(null);
        setDropNodes(false);
        return;
      }
      if (!canDrop || !source || !header.current || event.dataTransfer.getData(TABLE_GROUP_DRAG_TYPE) !== source.id) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = header.current.getBoundingClientRect();
      selection.moveGroup(source.id, group.id, event.clientY > bounds.top + bounds.height / 2);
      selection.setDraggedGroup(null);
      setDropAfter(null);
    }}>
    <div className="sidebar-table-group-row" ref={header} style={{ paddingLeft: 6 + depth * 14, color: group.color }}
      onContextMenu={(event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>
      <button type="button" ref={toggle} className="sidebar-table-group-toggle" aria-expanded={expanded} draggable
        title="Drag to reorder groups" style={{ cursor: selection.draggedGroup === group.id ? 'grabbing' : 'grab' }}
        onDragStart={(event) => {
          event.stopPropagation();
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(TABLE_GROUP_DRAG_TYPE, group.id);
          setMenu(null);
          selection.setDraggedGroup(group.id);
        }}
        onDragEnd={() => { selection.setDraggedGroup(null); setDropAfter(null); }}
        onClick={() => selection.collapseGroups(expanded, group.id)}>
        <span className={`chev${expanded ? ' open' : ''}`} aria-hidden="true">▶</span>
        <span className="sidebar-table-group-dot" style={{ background: group.color }} />
        <span className="name">{group.name}</span>
      </button>
      <button type="button" className="sidebar-table-group-edit" title="Edit Group"
        aria-label={`Edit group ${group.name}`} onClick={() => selection.editGroup(group)}>…</button>
    </div>
    {expanded && <div role="group">{children}</div>}
    {menu && <TableTreeContextMenu position={menu} onClose={() => setMenu(null)} onEscape={() => toggle.current?.focus()}>
      <TableGroupMenu group={group} onClose={() => setMenu(null)} />
    </TableTreeContextMenu>}
  </div>;
}

export function UngroupedTableDropArea({ containers, depth, children }: {
  containers: ReadonlySet<string>; depth: number; children?: ReactNode;
}) {
  const selection = useTableTreeSelection();
  const [hover, setHover] = useState(false);
  const nodes = selection.draggedNodes;
  const keys = new Set(nodes?.map(treeNodeKey));
  const canDrop = canDropTableNodes(nodes, containers)
    && selection.groups.some((group) => group.nodeKeys.some((key) => keys.has(key)));
  useEffect(() => { setHover(false); }, [nodes]);
  return <div role={containers.size ? 'group' : undefined} aria-label={containers.size ? 'Ungrouped tables and views' : undefined}
    style={{ boxShadow: canDrop && hover ? 'inset 0 0 0 2px var(--accent)' : undefined }}
    onDragOver={(event) => {
      if (!canDrop || !event.dataTransfer.types.includes(TABLE_NODES_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setHover(true);
    }}
    onDragLeave={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(false);
    }}
    onDrop={(event) => {
      if (!canDrop || !nodes || event.dataTransfer.getData(TABLE_NODES_DRAG_TYPE) !== tableNodesDragData(nodes)) return;
      event.preventDefault();
      event.stopPropagation();
      selection.assignGroup(nodes, null);
      selection.setDraggedNodes(null);
      setHover(false);
    }}>
    {canDrop && <div className="tree-msg" style={{ paddingLeft: 6 + depth * 14, paddingTop: 10, paddingBottom: 10 }}>
      Drop here to remove from Group
    </div>}
    {children}
  </div>;
}

export function TreeItem({ profileId, node, depth, filter, onSeparate }: { profileId: string; node: TreeNode; depth: number; filter: string; onSeparate?: (name: string) => void }) {
  const sc = useShortcuts();
  const selection = useTableTreeSelection();
  const selectedNodes = selection.selected.some((item) => treeNodeKey(item) === treeNodeKey(node)) ? selection.selected : [node];
  const multiple = selectedNodes.length > 1;
  const allTables = selectedNodes.every((item) => item.kind === 'table');
  const [importFormat, setImportFormat] = useState<TableImportFormat | null>(null);
  const [diagramTables, setDiagramTables] = useState<ObjectPath[] | null>(null);
  const [open, setOpen] = useState(() => depth === 0 && (node.kind === 'database'
    ? useApp.getState().connections[profileId]?.defaultContext.database === node.name
    : node.detail === 'default'));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const { openTab, newSqlTab, refreshTree, setTablePinned, setTableFavorites } = useApp();
  const conn = useApp((s) => s.connections[profileId]);
  const unsaved = useApp((s) => objectHasUnsavedChanges(s.tabs, s.gridDrafts, profileId, node.path, node.kind, s.unsavedStructureTabs));
  const saving = useApp((s) => objectIsSaving(s.tabs, s.gridDrafts, profileId, node.path, node.kind, s.unsavedStructureTabs));
  const pinnedTables = useApp((s) => s.pinnedTables);
  const favorites = useApp((s) => s.tableFavorites);
  const pinProfileId = conn?.profileId ?? profileId;
  const isSelected = !node.hasChildren && selection.selected.some((item) => treeNodeKey(item) === treeNodeKey(node));
  const draggable = node.kind === 'table' || node.kind === 'view';
  const dragging = selection.draggedNodes?.some((item) => treeNodeKey(item) === treeNodeKey(node));
  const isPinned = !node.hasChildren && pinnedTables.includes(pinnedTableKey(pinProfileId, node));
  const allSelectedPinned = !node.hasChildren && selectedNodes.every((item) => pinnedTables.includes(pinnedTableKey(pinProfileId, item)));
  const allSelectedFavorite = !node.hasChildren && selectedNodes.every((item) =>
    favorites.some((favorite) => favorite.kind !== 'folder' && favorite.profileId === pinProfileId && treeNodeKey(favorite) === treeNodeKey(item)));

  useLayoutEffect(() => {
    const target = selection.reveal?.node;
    if (!target?.path.name) return;
    if (node.hasChildren && treeNodeIsAncestor(node, { ...target.path, name: target.path.name })) setOpen(true);
    else if (!node.hasChildren && treeNodeKey(node) === treeNodeKey(target) && rowRef.current) selection.finishReveal(node, rowRef.current);
  }, [selection.reveal, node]);

  const container = nodePathAsContainer(node);
  const tableContainer = node.kind === 'schema' || (node.kind === 'database' && conn?.capabilities.hierarchy[1] === 'table');
  const canCreateHere = conn?.capabilities.createTable && (node.kind === 'schema' || (node.kind === 'database' && conn.capabilities.hierarchy[1] === 'table'));

  const isDefaultDatabase = node.kind === 'database' && conn?.defaultContext.database === node.name;
  const detail = node.kind === 'database' && conn
    ? node.detail?.startsWith('Database list limited:') ? node.detail : isDefaultDatabase ? 'default' : node.detail === 'default' ? undefined : node.detail
    : node.detail;

  async function setDefaultDatabase() {
    if (!conn || conn.scope || conn.status !== 'connected') return;
    try {
      const saved = await api.profiles.setDefaultDatabase(conn.profileId, node.name);
      useApp.setState((state) => ({
        profiles: state.profiles.map((entry) => entry.profile.id === saved.profile.id ? saved : entry),
        connections: Object.fromEntries(Object.entries(state.connections).map(([id, connection]) => [
          id,
          connection.profileId === saved.profile.id && !connection.scope
            ? { ...connection, defaultContext: { database: node.name } }
            : connection,
        ])),
      }));
      useApp.getState().toast('ok', `Default database set to ${node.name}.`);
    } catch (error) {
      useApp.getState().toast('error', errorInfo(error).message);
    }
  }

  function beginAction(action: TableAction) {
    setMenu(null);
    if (allTables && (action !== 'clone' || !multiple)) selection.action(action, selectedNodes);
  }
  function copyTreeSelection(fullPath: boolean) {
    const nodes = node.hasChildren ? [node] : selectedNodes;
    const text = nodes.map((item) => fullPath ? treeNodeFullPath(item) : item.name).join('\n');
    setMenu(null);
    rowRef.current?.focus();
    void navigator.clipboard.writeText(text).catch((error) => useApp.getState().toast('error', errorInfo(error).message));
  }

  function tableShortcut(event: KeyboardEvent<HTMLElement>) {
    if (node.kind !== 'table' || event.repeat || event.nativeEvent.isComposing) return;
    const copyFullPath = matchesAccelerator(event, effectiveAccelerator('table-copy-full-path', sc.overrides));
    if (copyFullPath || matchesAccelerator(event, effectiveAccelerator('sys-copy', sc.overrides))) {
      event.preventDefault();
      event.stopPropagation();
      copyTreeSelection(copyFullPath);
      return;
    }
    const action = matchesAccelerator(event, effectiveAccelerator('table-delete', sc.overrides)) ? 'delete'
      : matchesAccelerator(event, effectiveAccelerator('table-truncate', sc.overrides)) ? 'truncate' : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    beginAction(action);
  }

  const openObject = (view: 'data' | 'structure' = 'data', nodes: TreeNode[] = [node]) => {
    for (const item of nodes) openTab({ kind: 'table', profileId, object: item.path as ObjectPath, objectKind: item.kind === 'view' ? 'view' : 'table', initialView: view });
  };

  const sqlContext = () => ({ catalog: container.catalog, database: container.database, schema: container.schema });

  return (
    <>
      <div
        ref={rowRef}
        className={`tree-row${isSelected ? ' selected' : ''}${unsaved ? ' unsaved' : ''}`}
        style={{ paddingLeft: 6 + depth * 14, opacity: dragging ? 0.45 : undefined, cursor: draggable ? dragging ? 'grabbing' : 'grab' : undefined }}
        role="treeitem" aria-level={depth + 1} aria-selected={node.hasChildren ? undefined : isSelected} aria-expanded={node.hasChildren ? open : undefined}
        data-tree-node={node.hasChildren ? undefined : JSON.stringify(node)}
        draggable={draggable}
        onDragStart={(event) => {
          if (!draggable) { event.preventDefault(); return; }
          event.stopPropagation();
          event.dataTransfer.effectAllowed = 'copyMove';
          event.dataTransfer.setData(TABLE_NODES_DRAG_TYPE, tableNodesDragData(selectedNodes));
          setMenu(null);
          if (!isSelected) selection.select(node);
          selection.setDraggedNodes([...selectedNodes]);
        }}
        onDragEnd={() => selection.setDraggedNodes(null)}
        tabIndex={0}
        onCopy={(event) => {
          if (node.kind !== 'table') return;
          event.clipboardData.setData('text/plain', selectedNodes.map((item) => item.name).join('\n'));
          event.preventDefault();
        }}
        onKeyDown={(event) => {
          tableShortcut(event);
          if (event.key === 'Enter') { event.preventDefault(); if (node.hasChildren) setOpen((current) => !current); else openObject('data', selectedNodes); }
          if (!node.hasChildren && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation();
            const nodes = selection.visible();
            const index = nodes.findIndex((item) => treeNodeKey(item) === treeNodeKey(node));
            const next = nodes[event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : Math.max(0, Math.min(nodes.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
            if (next) { if (!event.ctrlKey && !event.metaKey || event.shiftKey) selection.select(next, event.ctrlKey || event.metaKey, event.shiftKey); selection.focus(next); }
          }
          if (!node.hasChildren && event.key === ' ') { event.preventDefault(); selection.select(node, event.ctrlKey || event.metaKey, event.shiftKey); }
        }}
        onClick={(event) => {
          event.currentTarget.focus();
          if (node.hasChildren) setOpen((current) => !current);
          else { selection.select(node, event.ctrlKey || event.metaKey, event.shiftKey); if (!event.ctrlKey && !event.metaKey && !event.shiftKey) openObject(); }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.currentTarget.focus();
          if (!node.hasChildren && !isSelected) selection.select(node);
          setMenu({ x: Math.max(8, Math.min(e.clientX, window.innerWidth - 240)), y: Math.max(8, Math.min(e.clientY, window.innerHeight - 300)) });
        }}
        title={node.hasChildren ? node.name : `${node.name} (${node.kind})${saving ? " — Saving in progress..." : unsaved ? " — Unsaved changes" : ""}`}
      >
        <span className={`chev${open ? ' open' : ''}`}>{node.hasChildren ? '▶' : ''}</span>
        <span className="ico"><ObjectIcon kind={node.kind} /></span>
        <span className="name">{node.name}</span>
        {isPinned && <span className="pin-ico" role="img" aria-label="Pinned" title="Pinned to top">
          <ContextMenuIcon name="pin" />
        </span>}
        {detail && <span className="detail"><UiLabel>{detail}</UiLabel></span>}
        {(saving || unsaved) && <SaveIndicator saving={saving} />}
      </div>
      {menu && (
        <TableTreeContextMenu position={menu} width={node.hasChildren ? 220 : 270}
          onClose={() => setMenu(null)} onEscape={() => rowRef.current?.focus()} onKeyDown={tableShortcut}>
          {!node.hasChildren && <ContextMenuItem icon="pin" label={allSelectedPinned ? 'Unpin' : 'Pin to top'}
            onClick={() => (setMenu(null), setTablePinned(pinProfileId, selectedNodes, !allSelectedPinned))} />}
          {!node.hasChildren && <ContextSubmenu label="Open" icon={<ContextMenuIcon name="open" />}>
            <ContextMenuItem icon="data" label="Data" onClick={() => (setMenu(null), openObject('data', selectedNodes))} />
            <ContextMenuItem icon="structure" label="Structure" onClick={() => (setMenu(null), openObject('structure', selectedNodes))} />
          </ContextSubmenu>}
          {(!node.hasChildren || tableContainer) && <>
            {!node.hasChildren && <div className="conn-menu-separator" role="separator" />}
            <ContextSubmenu label="Groups" icon={<ContextMenuIcon name="groups" />}>
              <TableGroupMenu nodes={node.hasChildren ? [] : selectedNodes}
                node={node.hasChildren ? undefined : node} scope={tableGroupContainer(container)} onClose={() => setMenu(null)} />
            </ContextSubmenu>
            <div className="conn-menu-separator" role="separator" />
          </>}
          <ContextMenuItem icon="sql" label="New SQL Query here" onClick={() => (setMenu(null), newSqlTab(profileId, '', sqlContext()))} />
          {!node.hasChildren && (
            <>
              <ContextMenuItem icon="bookmark" label={allSelectedFavorite ? 'Remove from Bookmarks' : 'Add to Bookmarks'}
                onClick={() => (setMenu(null), setTableFavorites(pinProfileId, selectedNodes, !allSelectedFavorite))} />
              {node.kind === 'table' && <ContextMenuItem icon="diagram" label="Show Selected ER Diagram" disabled={!allTables}
                onClick={() => { setMenu(null); setDiagramTables(selectedNodes.map((item) => item.path as ObjectPath)); }} />}
            </>
          )}
          {node.kind !== 'table' && <ContextMenuItem icon="path" label={multiple && !node.hasChildren ? 'Copy full paths' : 'Copy full path'}
            onClick={() => copyTreeSelection(true)} />}
          {node.kind === 'database' && conn?.status === 'connected' && !conn.scope && (
            <ContextMenuItem icon="default" label="Set as default" disabled={isDefaultDatabase}
              onClick={() => { setMenu(null); void setDefaultDatabase(); }} />
          )}
          {onSeparate && (node.kind === 'database' || node.kind === 'catalog') && (
            <ContextMenuItem icon="connection" label="Open in Separate Connection…" onClick={() => { setMenu(null); onSeparate(node.name); }} />
          )}
          {canCreateHere && (
            <ContextMenuItem icon="create" label="Create table…" onClick={() => (setMenu(null), openTab({ kind: 'create', profileId, container }))} />
          )}
          {tableContainer && <ContextSubmenu label="Import Table" icon={<ContextMenuIcon name="import" />}>
            {canCreateHere && <ContextMenuItem icon="file" label="From CSV…" onClick={() => { setMenu(null); setImportFormat('csv'); }} />}
            {canCreateHere && <ContextMenuItem icon="file" label="From JSON…" onClick={() => { setMenu(null); setImportFormat('json'); }} />}
            <ContextMenuItem icon="file" label="From SQL Dump…" onClick={() => { setMenu(null); setImportFormat('sql'); }} />
          </ContextSubmenu>}
          {!node.hasChildren && <>
            <div className="conn-menu-separator"  role="separator" />
            {node.kind === 'table' && <ContextSubmenu label="Import Table" icon={<ContextMenuIcon name="import" />} disabled={multiple}>
              <ContextMenuItem icon="file" label="From CSV…" onClick={() => { setMenu(null); setImportFormat('csv'); }} />
              <ContextMenuItem icon="file" label="From JSON…" onClick={() => { setMenu(null); setImportFormat('json'); }} />
              <ContextMenuItem icon="file" label="From SQL Dump…" onClick={() => { setMenu(null); setImportFormat('sql'); }} />
            </ContextSubmenu>}
            <ContextMenuItem icon="export" label={`Export ${selectedNodes.length} ${selectedNodes.length === 1 ? 'Table' : 'Tables'}…`} onClick={() => { setMenu(null); selection.export(selectedNodes); }} />
          </>}
          {allTables && conn?.capabilities.driver === 'mysql' && node.path.database && selectedNodes.every((item) => item.path.database === node.path.database) &&
            <ContextMenuItem icon="clone" label="Copy to Connection…" onClick={() => { setMenu(null); selection.copyToConnection(selectedNodes); }} />}
          {node.kind === 'table' && <>
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="copy" label={multiple ? 'Copy names' : 'Copy name'} shortcut="sys-copy" onClick={() => copyTreeSelection(false)} />
            <ContextMenuItem icon="path" label={multiple ? 'Copy full paths' : 'Copy full path'} shortcut="table-copy-full-path" onClick={() => copyTreeSelection(true)} />
            <ContextMenuItem icon="clone" label="Clone…" disabled={multiple} onClick={() => beginAction('clone')} />
            <ContextMenuItem icon="truncate" label={multiple ? `Truncate ${selectedNodes.length} Tables…` : 'Truncate…'}
              disabled={!allTables} destructive shortcut="table-truncate" onClick={() => beginAction('truncate')} />
            <ContextMenuItem icon="delete" label={multiple ? `Delete ${selectedNodes.length} Tables…` : 'Delete…'}
              disabled={!allTables} destructive shortcut="table-delete" onClick={() => beginAction('delete')} />
          </>}
          {node.hasChildren && <ContextMenuItem icon="refresh" label="Refresh" onClick={() => (setMenu(null), refreshTree(profileId, container), setOpen(true))} />}
        </TableTreeContextMenu>
      )}
      {importFormat && <TableImportDialog profileId={profileId} object={node.hasChildren ? { ...container, name: '' } : node.path as ObjectPath} format={importFormat} onClose={() => setImportFormat(null)} />}
      {diagramTables && <SchemaTools profileId={profileId} initialTables={diagramTables} onClose={() => setDiagramTables(null)} />}
      {open && node.hasChildren && <TreeChildren profileId={profileId} parent={node} depth={depth + 1} filter={filter} />}
    </>
  );
}
