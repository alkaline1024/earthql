import { localizeUiText } from '../../../shared/ui-labels';
import { useAppLanguage } from '../app-language';
import { UiLabel } from './LocalizedText';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type DragEvent, type ReactNode } from 'react';
import { describePath } from '@earthql/core';
import { connectionName, profileOf, tabsForConnection, useApp, type PaneId, type Tab } from '../store';
import { TAB_GROUP_COLORS, type TabGroup } from '../tab-groups';
import { SaveIndicator } from './SaveIndicator';
import { hasUnsavedChanges } from '../unsaved-changes';
import { ContextMenuIcon, ContextMenuItem } from './ContextMenuItem';
import { ContextSubmenu } from './ContextSubmenu';
import { Modal } from './common';
import { useShortcuts } from './Shortcut';
import { ObjectIcon } from './ObjectIcon';
import { tabInsertionTarget } from '../tab-drop';

export function tabTitle(tab: Tab) {
  if (tab.customTitle) return tab.customTitle;
  if (tab.kind === 'table') return tab.object.name;
  return tab.kind === 'sql' ? tab.title : 'New table';
}

interface TabMenu {
  x: number;
  y: number;
  tabId?: string;
  groupId?: string;
}

interface GroupEditor {
  id?: string;
  name: string;
  color: string;
  ids: string[];
}

interface DropTarget {
  id: string | null;
  after: boolean;
}

export function TabBar({ pane = 'main', titlebarControl, endControl }: { pane?: PaneId; titlebarControl?: ReactNode; endControl?: ReactNode }) {
  const language = useAppLanguage((state) => state.language);
  const sc = useShortcuts();
  const {
    tabs: allTabs, activeTabId: globalActiveTabId, activeProfileId, connectionTabGroups, workspaceUnavailable, activateTab, closeTab, closeTabs, newSqlTab: createSqlTab, refreshTab, renameTab,
    splitPane, focusPane, moveTabToPane, draggedTabId, draggedTabWidth, setDraggedTabId,
    tabGroups, moveTab, moveTabsToGroup, createTabGroup, renameTabGroup, setTabGroupColor, toggleTabGroupCollapsed, removeTabGroup,
    openSplit,
  } = useApp();
  const scopeTabs = tabsForConnection({ tabs: allTabs, activeProfileId, connectionTabGroups, workspaceUnavailable });
  const scopeTabIds = new Set(scopeTabs.map(({ id }) => id));
  const tabs = scopeTabs.filter((tab) => pane === 'split' ? splitPane?.tabIds.includes(tab.id) : !splitPane?.tabIds.includes(tab.id));
  const activeTabId = pane === 'split' ? splitPane?.tabId : splitPane ? splitPane.mainTabId : globalActiveTabId;
  function newSqlTab(profileId: string) { focusPane(pane); createSqlTab(profileId); }
  const unsavedStructureTabs = useApp((s) => s.unsavedStructureTabs);
  const gridDrafts = useApp((s) => s.gridDrafts);
  const [menu, setMenu] = useState<TabMenu | null>(null);
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const [closeTip, setCloseTip] = useState<TabMenu | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const previousTabPositions = useRef(new Map<string, number>());
  const reorderAnimations = useRef(new WeakMap<HTMLElement, Animation>());
  const dragSlots = useRef<{ id: string; scroll: number; slots: { id: string; center: number }[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dragGroupId, setDragGroupId] = useState<string | null>(null);
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null);
  const [groupError, setGroupError] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const focusBeforeMenu = useRef<HTMLElement | null>(null);
  const target = tabs.find((tab) => tab.id === menu?.tabId);
  const menuGroup = tabGroups.find((group) => group.id === menu?.groupId);
  const profileId = target?.profileId ?? activeProfileId;

  const groupOf = new Map(tabGroups.flatMap((group) => group.tabIds.map((id) => [id, group] as const)));
  const segments: { group: TabGroup | null; tabs: Tab[] }[] = [];
  for (const tab of tabs) {
    const group = groupOf.get(tab.id) ?? null;
    const last = segments.at(-1);
    if (last && last.group?.id === group?.id) last.tabs.push(tab);
    else segments.push({ group, tabs: [tab] });
  }

  useEffect(() => {
    if (draggedTabId) return;
    dragSlots.current = null;
    setDropTarget(null);
    setDragGroupId(null);

  }, [draggedTabId]);

  useLayoutEffect(() => {
    const elements = barRef.current?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [];
    const positions = new Map<string, number>();
    for (const element of elements) {
      const id = element.dataset.tabId!;
      if (id === draggedTabId) continue;
      reorderAnimations.current.get(element)?.cancel();
      const left = element.getBoundingClientRect().left;
      const previous = previousTabPositions.current.get(id);
      positions.set(id, left);
      if (draggedTabId && previous !== undefined && Math.abs(previous - left) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const animation = element.animate(
          [{ transform: `translateX(${previous - left}px)` }, { transform: 'translateX(0)' }],
          { duration: 140, easing: 'ease-out' },
        );
        reorderAnimations.current.set(element, animation);
      }
    }
    previousTabPositions.current = positions;
  });

  function measureSlots(id: string) {
    const strip = barRef.current?.querySelector<HTMLElement>('.tabs');
    dragSlots.current = { id, scroll: strip?.scrollLeft ?? 0,
      slots: [...(strip?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [])]
        .filter((element) => element.dataset.tabId !== id)
        .map((element) => { const rect = element.getBoundingClientRect(); return { id: element.dataset.tabId!, center: rect.left + rect.width / 2 }; }),
    };
  }

  const pointerDrag = useRef<{ id: string; x: number; y: number; width: number; moving: boolean; source: HTMLElement; offsetX: number; offsetY: number; ghost?: HTMLElement } | null>(null);

  useEffect(() => () => pointerDrag.current?.ghost?.remove(), []);

  const pointerTarget = useRef<HTMLElement | null>(null);

  function tabBarAt(x: number, y: number) {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-tab-bar-pane]')).find((bar) => {
      const rect = bar.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    }) ?? null;
  }

  function panelAt(x: number, y: number) {
    return document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-tab-drop-pane]') ?? null;
  }

  function workspaceEdgeAt(x: number, y: number) {
    const workspace = barRef.current?.closest<HTMLElement>('.main-split');
    if (!workspace) return null;
    const rect = workspace.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return null;
    const left = x - rect.left;
    const right = rect.right - x;
    const bottom = rect.bottom - y;
    const distance = Math.min(left, right, bottom);
    if (distance > 36) return null;
    const side = distance === bottom ? 'down' : distance === left ? 'left' : 'right';
    return { workspace, side } as const;
  }

  function markPointerTarget(target: HTMLElement | null, edge = '') {
    if (pointerTarget.current === target && target?.getAttribute('data-pointer-drop') === edge) return;
    pointerTarget.current?.removeAttribute('data-pointer-drop');
    pointerTarget.current = target;
    target?.setAttribute('data-pointer-drop', edge);
  }

  function updatePointerDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = pointerDrag.current;
    if (!drag || !(event.buttons & 1)) return;
    if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
    if (!drag.moving) {
      drag.moving = true;
      measureSlots(drag.id);
      const ghost = drag.source.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-tab-id');
      ghost.classList.remove('dragging-source');
      ghost.classList.add('tab-drag-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      ghost.style.width = `${drag.width}px`;
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      setMenu(null);
      setCloseTip(null);
      setDraggedTabId(drag.id, drag.width);
    }
    if (drag.ghost) {
      drag.ghost.style.transform = `translate(${event.clientX - drag.offsetX}px, ${event.clientY - drag.offsetY}px)`;
    }
    const edge = workspaceEdgeAt(event.clientX, event.clientY);
    if (edge) {
      markPointerTarget(edge.workspace, edge.side);
      setDropTarget(null);
      return;
    }
    const destination = tabBarAt(event.clientX, event.clientY);
    const panel = destination ? null : panelAt(event.clientX, event.clientY);
    markPointerTarget(destination !== barRef.current ? destination ?? panel : null);
    if (destination !== barRef.current) {
      setDropTarget(null);
      return;
    }
    const snapshot = dragSlots.current;
    if (!snapshot) return;
    const strip = barRef.current?.querySelector('.tabs');
    setDropTarget(tabInsertionTarget(snapshot.slots, event.clientX + (strip?.scrollLeft ?? 0) - snapshot.scroll));
  }

  function finishPointerDrag(event: React.PointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = pointerDrag.current;
    pointerDrag.current = null;
    drag?.ghost?.remove();
    if (!drag?.moving) return;
    markPointerTarget(null);
    const edge = cancelled ? null : workspaceEdgeAt(event.clientX, event.clientY);
    const destination = cancelled || edge ? null : tabBarAt(event.clientX, event.clientY);
    if (edge) openSplit(drag.id, edge.side);
    else if (destination) {
      const samePane = destination === barRef.current;
      const strip = destination.querySelector('.tabs');
      const snapshot = dragSlots.current;
      const slots = samePane && snapshot ? snapshot.slots :
        Array.from(destination.querySelectorAll<HTMLElement>('[data-tab-id]'))
          .filter((element) => element.dataset.tabId !== drag.id)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return { id: element.dataset.tabId!, center: rect.left + rect.width / 2 };
          });
      const x = event.clientX + (samePane && snapshot ? (strip?.scrollLeft ?? 0) - snapshot.scroll : 0);
      const target = tabInsertionTarget(slots, x);
      const destinationPane = destination.dataset.tabBarPane === 'split' ? 'split' : 'main';
      if (!samePane) moveTabToPane(drag.id, destinationPane);
      moveTabsToGroup([drag.id], target.id ? groupOf.get(target.id)?.id ?? null : null);
      if (target.id) moveTab(drag.id, target.id, target.after);
    } else if (!cancelled) {
      const panel = panelAt(event.clientX, event.clientY);
      if (panel) {
        moveTabToPane(drag.id, panel.dataset.tabDropPane === 'split' ? 'split' : 'main');
        activateTab(drag.id);
      }
    }
    setDraggedTabId(null);
    setDropTarget(null);
    dragSlots.current = null;
  }

  function updateDrop(event: DragEvent<HTMLDivElement>) {
    const sourceId = useApp.getState().draggedTabId;
    if (!sourceId || !event.dataTransfer.types.includes('application/x-earthql-tab')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragSlots.current?.id !== sourceId) measureSlots(sourceId);
    const strip = barRef.current?.querySelector<HTMLElement>('.tabs');
    const bounds = strip?.getBoundingClientRect();
    if (strip && bounds) {
      if (event.clientX < bounds.left + 28) strip.scrollLeft -= 16;
      else if (event.clientX > bounds.right - 28) strip.scrollLeft += 16;
    }
    const snapshot = dragSlots.current!;
    const scrollDelta = (strip?.scrollLeft ?? 0) - snapshot.scroll;
    const next = tabInsertionTarget(snapshot.slots, event.clientX + scrollDelta);
    setDropTarget((previous) => previous?.id === next.id && previous.after === next.after ? previous : next);
    setDragGroupId(null);
  }

  function finishDrop(event: DragEvent<HTMLDivElement>) {
    const id = event.dataTransfer.getData('application/x-earthql-tab');
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    if (!tabs.some((tab) => tab.id === id)) moveTabToPane(id, pane);
    const target = dropTarget ?? { id: tabs.filter((tab) => tab.id !== id).at(-1)?.id ?? null, after: true };
    moveTabsToGroup([id], target.id ? groupOf.get(target.id)?.id ?? null : null);
    if (target.id) moveTab(id, target.id, target.after);
    setDraggedTabId(null);
    setDropTarget(null);
    dragSlots.current = null;
  }

  function dropSlot() {
    return <div className="tab-drop-slot" aria-hidden="true" style={{ width: draggedTabWidth }} />;
  }

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  function openMenu(x: number, y: number, tabId?: string, groupId?: string) {
    focusBeforeMenu.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCloseTip(null);
    setMenu({ x, y, tabId, groupId });
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      setMenu(null);
      focusBeforeMenu.current?.focus();
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const root = (event.target as HTMLElement).closest('[role="menu"]') ?? event.currentTarget;
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      .filter((button) => button.closest('[role="menu"]') === root);
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === 'Home') buttons[0]?.focus();
    else if (event.key === 'End') buttons.at(-1)?.focus();
    else buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  }

  function showCloseTip(button: HTMLButtonElement, tabId: string) {
    const rect = button.getBoundingClientRect();
    setCloseTip({ x: rect.right, y: rect.bottom + 5, tabId });
  }

  function hideCloseTip(tabId: string) {
    setCloseTip((tip) => tip?.tabId === tabId ? null : tip);
  }

  function invoke(action: () => void) {
    setMenu(null);
    action();
  }

  function openGroupEditor(seed: GroupEditor) {
    setMenu(null);
    setGroupError('');
    setGroupEditor(seed);
  }

  function saveGroupEditor(event: FormEvent) {
    event.preventDefault();
    if (!groupEditor) return;
    const name = groupEditor.name.trim();
    if (!name) { setGroupError('Enter a group name.'); return; }
    if (tabGroups.some((group) => group.id !== groupEditor.id && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setGroupError('A group with this name already exists.');
      return;
    }
    if (groupEditor.id) {
      renameTabGroup(groupEditor.id, name);
      setTabGroupColor(groupEditor.id, groupEditor.color);
    } else {
      createTabGroup(name, groupEditor.ids, groupEditor.color);
    }
    setGroupEditor(null);
  }

  function renderTab(tab: Tab) {
    const profile = profileOf(tab.profileId)?.profile;
    const title = tabTitle(tab);
    const saving = !!gridDrafts[tab.id]?.saving || unsavedStructureTabs[tab.id] === 'saving';
    const unsaved = hasUnsavedChanges(gridDrafts[tab.id]) || !!unsavedStructureTabs[tab.id];
    const detail = tab.kind === 'table' ? describePath(tab.object) : title;
    const subtitle = tab.kind === 'table' ? describePath({ ...tab.object, name: '' }).replace(/\.$/, '') : '';
    return (
      <Fragment key={tab.id}>
      {dropTarget?.id === tab.id && !dropTarget.after && dropSlot()}
      <div
        onDoubleClick={() => useApp.getState().keepTab(tab.id)}
        data-tab-id={tab.id}
        className={`tab no-drag${tab.id === activeTabId ? ' active' : ''}${draggedTabId === tab.id ? ' dragging-source' : ''}`}
        style={{ '--env': profile?.env.color ?? 'transparent', ...(draggedTabId === tab.id ? { width: draggedTabWidth } : {}) } as CSSProperties}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.ctrlKey || (event.target instanceof Element && event.target.closest('button'))) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          pointerDrag.current = {
            id: tab.id, x: event.clientX, y: event.clientY, width: rect.width, moving: false,
            source: event.currentTarget, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top,
          };
          barRef.current?.setPointerCapture(event.pointerId);
          activateTab(tab.id);
        }}
        onMouseDown={(event) => {
          if (event.button === 1) closeTab(tab.id);
        }}
        title={`${connectionName(tab.profileId)}${profile?.env.name ? ` (${profile.env.name})` : ''} — ${detail}`}
      >
        <span className="stripe" />
        <ObjectIcon kind={tab.kind === 'sql' ? 'sql' : tab.kind === 'create' ? 'create' : tab.objectKind === 'view' ? 'view' : 'table'} />
        <span className="t-title">
          <span className="t-name-line">
            <span className="t-name" style={tab.preview ? { fontStyle: 'italic' } : undefined}>{title}</span>
            {(saving || unsaved) && <SaveIndicator saving={saving} />}
          </span>
          <div className="t-sub">{tab.kind === 'table' ? profile?.name : connectionName(tab.profileId)}{subtitle ? ` · ${subtitle}` : ''}</div>
        </span>
        <button
          type="button"
          className="t-close"
          aria-label={localizeUiText(language, 'Close tab')}
          title=""
          onMouseDown={(event) => event.stopPropagation()}
          onMouseEnter={(event) => showCloseTip(event.currentTarget, tab.id)}
          onMouseLeave={() => hideCloseTip(tab.id)}
          onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showCloseTip(event.currentTarget, tab.id); }}
          onBlur={() => hideCloseTip(tab.id)}
          onClick={() => { hideCloseTip(tab.id); closeTab(tab.id); }}
        >
          ×
        </button>
      </div>
      {dropTarget?.id === tab.id && dropTarget.after && dropSlot()}
      </Fragment>
    );
  }

  return (
    <>
      <div className="main-top drag" data-tab-bar-pane={pane} ref={barRef} onDragOver={updateDrop} onDrop={finishDrop}
        onPointerMove={updatePointerDrag} onPointerUp={finishPointerDrag} onPointerCancel={(event) => finishPointerDrag(event, true)} onLostPointerCapture={(event) => finishPointerDrag(event, true)}
        onDragLeave={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) {
            setDropTarget(null);
            setDragGroupId(null);
            dragSlots.current = null;
          }
        }}>
        {titlebarControl}
        {activeProfileId && (
          <button
            type="button"
            className="btn text no-drag new-sql-tab"
            aria-label={localizeUiText(language, 'New SQL Query')}
            aria-keyshortcuts={sc.aria('new-sql-tab')}
            data-tooltip={sc.hint('+ New SQL Query', 'new-sql-tab')}
            onClick={() => {
              const selectedConnection = useApp.getState().activeProfileId;
              if (selectedConnection) newSqlTab(selectedConnection);
            }}
          >
            ＋ SQL
          </button>
        )}
        <div
          className="tabs no-drag"
          onContextMenu={(event) => {
            event.preventDefault();
            const tabId = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tab-id]')?.dataset.tabId : undefined;
            openMenu(event.clientX, event.clientY, tabId);
          }}
          onScroll={() => setCloseTip(null)}
        >
          <div className="tabs-content">
          {segments.map(({ group, tabs: segmentTabs }, index) => {
            if (!group) return <Fragment key={`u-${segmentTabs[0]?.id ?? index}`}>{segmentTabs.map(renderTab)}</Fragment>;
            return (
              <div key={`${group.id}:${segmentTabs[0].id}`} className="tab-group" style={{ '--group-color': group.color } as CSSProperties}>
                <button
                  type="button"
                  data-group-id={group.id}
                  className={`tab-group-label${dragGroupId === group.id ? ' drop-target' : ''}`}
                  aria-expanded={!group.collapsed}
                  onClick={() => toggleTabGroupCollapsed(group.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openMenu(event.clientX, event.clientY, undefined, group.id);
                  }}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes('application/x-earthql-tab')) return;
                    event.preventDefault();
                    event.stopPropagation();

                    event.dataTransfer.dropEffect = 'move';
                    setDragGroupId(group.id);
                    setDropTarget(null);
                  }}
                  onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragGroupId(null); }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const sourceId = event.dataTransfer.getData('application/x-earthql-tab');
                    if (sourceId) {
                      moveTabToPane(sourceId, pane);
                      moveTabsToGroup([sourceId], group.id);
                      if (group.collapsed) toggleTabGroupCollapsed(group.id);
                    }
                    setDraggedTabId(null);

                    setDropTarget(null);
                    setDragGroupId(null);
                  }}
                >
                  <span aria-hidden="true">{group.collapsed ? '▸' : '▾'}</span>
                  <span className="grow">{group.name}</span>
                  <span className="muted">{group.tabIds.filter((id) => tabs.some((tab) => tab.id === id)).length}</span>
                </button>
                {!group.collapsed && segmentTabs.map(renderTab)}
                {dragGroupId === group.id && dropSlot()}
              </div>
            );
          })}
          {draggedTabId && dropTarget?.id === null && !dragGroupId && dropSlot()}
          </div>
        </div>
        {endControl}
      </div>
      {closeTip && !menu && tabs.some((tab) => tab.id === closeTip.tabId) && (
        <div className="tab-close-tooltip" aria-hidden="true" style={{ left: closeTip.x, top: closeTip.y }}>{sc.hint('Close', 'close-tab')}</div>
      )}
      {menu && (
        <div className="tab-context-menu tab-actions-menu" ref={menuRef} role="menu" aria-label="Tab actions" onKeyDown={onMenuKey}>
          {menuGroup && (
            <>
              <ContextMenuItem icon="edit" label="Rename Group…"
                onClick={() => invoke(() => openGroupEditor({ id: menuGroup.id, name: menuGroup.name, color: menuGroup.color, ids: [] }))} />
              <ContextMenuItem icon="removeGroup" label="Remove Group (keep tabs)" onClick={() => invoke(() => removeTabGroup(menuGroup.id))} />
              <div className="conn-menu-separator" role="separator" />
            </>
          )}
          <ContextMenuItem icon="create" label="New SQL Query" shortcut="new-sql-tab" disabled={!profileId}
            onClick={() => invoke(() => { if (profileId) newSqlTab(profileId); })} />
          {target && (
            <>
              <div className="conn-menu-separator" role="separator" />
              <ContextMenuItem icon="refresh" label="Refresh" shortcut="refresh" onClick={() => invoke(() => refreshTab(target.id))} />
              <ContextMenuItem icon="edit" label="Rename Tab" onClick={() => invoke(() => setRename({ id: target.id, title: tabTitle(target) }))} />
              <ContextSubmenu label="Add to Group" icon={<ContextMenuIcon name="addGroup" />}>
                <ContextMenuItem icon="removeGroup" label="Ungrouped" onClick={() => invoke(() => moveTabsToGroup([target.id], null))} />
                {tabGroups.filter((group) => group.tabIds.some((id) => scopeTabIds.has(id))).map((group) => (
                  <ContextMenuItem icon="groups" key={group.id} label={group.name} onClick={() => invoke(() => moveTabsToGroup([target.id], group.id))} />
                ))}
                <div className="conn-menu-separator" role="separator" />
                <ContextMenuItem icon="create" label="New Group…"
                  onClick={() => invoke(() => openGroupEditor({ name: '', color: TAB_GROUP_COLORS[0], ids: [target.id] }))} />
              </ContextSubmenu>
              <div className="conn-menu-separator" role="separator" />
              <ContextMenuItem icon="splitLeft" label="Split Left" shortcut="split-left" onClick={() => invoke(() => openSplit(target.id, 'left'))} />
              <ContextMenuItem icon="splitRight" label="Split Right" shortcut="split-right" onClick={() => invoke(() => openSplit(target.id, 'right'))} />
              <ContextMenuItem icon="splitUp" label="Split Up" shortcut="split-up" onClick={() => invoke(() => openSplit(target.id, 'up'))} />
              <ContextMenuItem icon="splitDown" label="Split Down" shortcut="split-down" onClick={() => invoke(() => openSplit(target.id, 'down'))} />
              <div className="conn-menu-separator" role="separator" />
              <ContextMenuItem icon="close" label="Close Tab" shortcut="close-tab" onClick={() => invoke(() => closeTab(target.id))} />
              <ContextMenuItem icon="closeOthers" label="Close Other Tabs" shortcut="close-other-tabs" disabled={tabs.length < 2}
                onClick={() => invoke(() => closeTabs(tabs.filter((tab) => tab.id !== target.id).map((tab) => tab.id), target.id))} />
              <ContextMenuItem icon="closeAll" label="Close All" shortcut="close-all-tabs" onClick={() => invoke(() => closeTabs(tabs.map((tab) => tab.id)))} />
            </>
          )}
        </div>
      )}
      {rename && tabs.some((tab) => tab.id === rename.id) && (
        <Modal title="Rename Tab" narrow onClose={() => setRename(null)}>
          <form onSubmit={(event) => { event.preventDefault(); if (rename.title.trim()) { renameTab(rename.id, rename.title); setRename(null); } }}>
            <label htmlFor="tab-name">Tab name</label>
            <input id="tab-name" className="input" style={{ width: '100%', marginTop: 4 }} autoFocus value={rename.title}
              onFocus={(event) => event.currentTarget.select()} onChange={(event) => setRename({ ...rename, title: event.target.value })} />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" className="btn" onClick={() => setRename(null)}><UiLabel>Cancel</UiLabel></button>
              <button type="submit" className="btn primary" disabled={!rename.title.trim()}><UiLabel>Rename</UiLabel></button>
            </div>
          </form>
        </Modal>
      )}
      {groupEditor && (
        <Modal title={groupEditor.id ? 'Rename Group' : 'New Group'} narrow onClose={() => setGroupEditor(null)}>
          <form onSubmit={saveGroupEditor} style={{ display: 'grid', gap: 12 }}>
            <label htmlFor="tab-group-name"><UiLabel>Group name</UiLabel></label>
            <input id="tab-group-name" className="input" style={{ width: '100%', marginTop: -6 }} autoFocus value={groupEditor.name}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setGroupEditor({ ...groupEditor, name: event.target.value })} />
            {!groupEditor.id && groupEditor.ids.length > 0 && <span className="muted">Move {groupEditor.ids.length} tab{groupEditor.ids.length === 1 ? '' : 's'} into this group.</span>}
            <div className="row" role="radiogroup" aria-label="Group color" style={{ gap: 6 }}>
              {TAB_GROUP_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={groupEditor.color === color}
                  aria-label={color}
                  className="tab-group-swatch"
                  style={{ '--swatch': color } as CSSProperties}
                  onClick={() => setGroupEditor({ ...groupEditor, color })}
                >
                  {groupEditor.color === color && <span aria-hidden="true">✓</span>}
                </button>
              ))}
            </div>
            {groupError && <span role="alert" style={{ color: 'var(--danger)' }}><UiLabel>{groupError}</UiLabel></span>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setGroupEditor(null)}><UiLabel>Cancel</UiLabel></button>
              <button type="submit" className="btn primary"><UiLabel>{groupEditor.id ? 'Save' : 'Create Group'}</UiLabel></button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
