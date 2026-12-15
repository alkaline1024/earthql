import { useAppMessage } from '../app-language';
import { UiLabel } from './LocalizedText';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useApp } from '../store';
import { DEFAULT_WORKSPACE_NAME, type SavedWorkspace } from '../workspaces';
import { ContextMenuIcon, ContextMenuItem } from './ContextMenuItem';
import { useAnchoredMenu } from './ToolbarMenu';

type WorkspaceForm = { kind: 'new' | 'save' } | { kind: 'rename' | 'delete'; workspace: SavedWorkspace };
type WorkspaceActions = { workspace: SavedWorkspace; anchor: HTMLButtonElement; point?: { x: number; y: number } };

const formLabels = {
  new: { title: 'New Workspace', submit: 'Create' },
  save: { title: 'Save Workspace As', submit: 'Save' },
  rename: { title: 'Rename Workspace', submit: 'Rename' },
  delete: { title: 'Delete Workspace', submit: 'Delete' },
};

export function WorkspacesMenu() {
  const text = useAppMessage();
  const { workspaceLibrary, workspaceId, workspaceStarted, workspaceBusy, workspaceUnavailable, profiles, connectErrors, connecting,
    openWorkspace, newWorkspace, saveWorkspaceAs, renameWorkspace, duplicateWorkspace, deleteWorkspace, connect } = useApp();
  const { open, setOpen, root } = useAnchoredMenu();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const actionsMenu = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [actions, setActions] = useState<WorkspaceActions | null>(null);
  const [form, setForm] = useState<WorkspaceForm | null>(null);
  const [name, setName] = useState('');
  const { saved, last, defaultSession } = workspaceLibrary;
  const current = saved.find(({ id }) => id === workspaceId);
  const defaultIsCurrent = workspaceStarted && workspaceId === null;
  const currentName = current?.name ?? (defaultIsCurrent ? DEFAULT_WORKSPACE_NAME : null);
  const lastName = last?.id === null ? DEFAULT_WORKSPACE_NAME : saved.find(({ id }) => id === last?.id)?.name;
  const shown = open && !workspaceBusy;

  useLayoutEffect(() => {
    if (shown && !form) menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [shown, form]);

  useLayoutEffect(() => {
    const popup = actionsMenu.current;
    if (!shown || !actions || !popup) return;
    const row = actions.anchor.getBoundingClientRect();
    const left = actions.point?.x ?? row.right + 4;
    const top = actions.point?.y ?? row.top;
    popup.style.left = `${Math.max(8, Math.min(left, window.innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(top, window.innerHeight - popup.offsetHeight - 8))}px`;
    popup.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [shown, actions]);

  useLayoutEffect(() => {
    if (form?.kind === 'rename') nameInput.current?.select();
  }, [form]);

  useEffect(() => {
    if (!shown || !actions) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !actionsMenu.current?.contains(event.target) && !actions.anchor.contains(event.target)) {
        setActions(null);
      }
    };
    const resize = () => setActions(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', resize);
    };
  }, [shown, actions]);

  function close() {
    trigger.current?.focus();
    setActions(null);
    setOpen(false);
  }

  function closeActions() {
    actions?.anchor.focus();
    setActions(null);
  }

  function beginForm(next: WorkspaceForm) {
    setName(next.kind === 'rename' ? next.workspace.name : '');
    setActions(null);
    setForm(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form || workspaceBusy) return;
    if (form.kind === 'delete') {
      if (await deleteWorkspace(form.workspace.id)) close();
      return;
    }
    if (!name.trim()) return;
    if (form.kind === 'rename') {
      if (renameWorkspace(form.workspace.id, name)) setForm(null);
      return;
    }
    if (form.kind === 'save' ? saveWorkspaceAs(name) : await newWorkspace(name)) close();
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    const index = items.findIndex((item) => item === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  }

  return <div className="workspace-control no-drag" ref={root}
    onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={(event) => {
      if (!shown) return;
      if (event.key === 'ArrowLeft' && actions) {
        event.preventDefault();
        event.stopPropagation();
        closeActions();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (actions) closeActions();
        else if (form) setForm(null);
        else close();
      }
    }}>
    <button className="btn small ghost workspace-launcher" type="button" ref={trigger}
      aria-haspopup="menu" aria-expanded={shown} aria-controls={shown ? 'workspaces-popup' : undefined}
      title={defaultIsCurrent ? text('workspacesMenu.defaultWorkspace') : currentName ?? text('workspacesMenu.workspaces')}
      onClick={() => { setForm(null); setActions(null); setOpen(!open); }}>
      <ContextMenuIcon name="groups" />
      <span><UiLabel>Workspaces</UiLabel></span>
      {currentName && <span className="workspace-current-name"><UiLabel>{defaultIsCurrent ? 'Default' : currentName}</UiLabel></span>}
    </button>
    {shown && (form ? (
      <form id="workspaces-popup" className="workspace-name-popup" role={form.kind === 'delete' ? 'alertdialog' : 'dialog'}
        aria-label={formLabels[form.kind].title}
        aria-describedby={form.kind === 'delete' ? 'workspace-delete-description' : undefined} onSubmit={submit}>
        {form.kind === 'delete' ? (
          <p id="workspace-delete-description">Delete “{form.workspace.name}” and its saved tabs and drafts?</p>
        ) : (
          <label className="workspace-name-field">
            Workspace name
            <input ref={nameInput} className="input" value={name} maxLength={100} autoFocus onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        <div className="row workspace-name-actions">
          <button className="btn small" type="button" autoFocus={form.kind === 'delete'} onClick={() => setForm(null)}><UiLabel>Cancel</UiLabel></button>
          <button className={`btn small ${form.kind === 'delete' ? 'danger' : 'primary'}`} type="submit"
            disabled={form.kind !== 'delete' && !name.trim()}>{formLabels[form.kind].submit}</button>
        </div>
      </form>
    ) : (
      <div id="workspaces-popup" className="toolbar-menu workspace-menu" role="menu" aria-label="Workspaces" ref={menu}
        onKeyDown={moveFocus} onScroll={() => setActions(null)}>
        <ContextMenuItem icon="create" label="New Workspace" onClick={() => beginForm({ kind: 'new' })} />
        <ContextMenuItem icon="file" label="Save Workspace As…" onClick={() => beginForm({ kind: 'save' })} />
        {last && <button type="button" role="menuitem" title={last?.id === null ? text('workspacesMenu.defaultWorkspace') : lastName} onClick={() => {
          close();
          void openWorkspace(last);
        }}>
          <span className="context-menu-label"><ContextMenuIcon name="history" /><span>Open Latest Workspace</span></span>
        </button>}
        <div className="workspace-menu-group" role="group" aria-label="Default workspace">
          <button type="button" role="menuitem" aria-current={defaultIsCurrent ? 'true' : undefined} onClick={() => {
            close();
            void openWorkspace({ id: null, session: defaultSession });
          }}>
            <span>{DEFAULT_WORKSPACE_NAME}</span>
            {defaultIsCurrent && <ContextMenuIcon name="default" />}
          </button>
        </div>
        {saved.length > 0 && <div className="workspace-menu-group" role="group" aria-label="Saved workspaces">
          <div className="workspace-menu-heading muted small" aria-hidden="true"><UiLabel>Saved workspaces</UiLabel></div>
          {saved.map((workspace) => {
            const { id, name, session } = workspace;
            const showActions = actions?.workspace.id === id;
            return <div className="workspace-saved-row" role="presentation" key={id}
              onContextMenu={(event) => {
                event.preventDefault();
                const anchor = event.currentTarget.querySelector<HTMLButtonElement>('.workspace-row-actions');
                if (anchor) setActions({ workspace, anchor, point: { x: event.clientX, y: event.clientY } });
              }}>
              <button type="button" role="menuitem" className="workspace-open-saved"
                aria-current={id === workspaceId ? 'true' : undefined} onClick={() => {
                  close();
                  void openWorkspace({ id, session });
                }}>
                <span className="workspace-menu-item">
                  <span>{name}</span>
                  <small className="muted">{session.connections.length} connections · {session.tabs.length} tabs</small>
                </span>
              </button>
              <button type="button" role="menuitem" className="workspace-row-actions" aria-label={`Actions for ${name}`}
                aria-haspopup="menu" aria-expanded={showActions} aria-controls={showActions ? 'workspace-actions-menu' : undefined}
                onClick={(event) => setActions(showActions ? null : { workspace, anchor: event.currentTarget })}>
                {id === workspaceId && <ContextMenuIcon name="default" />}
                <MaterialIcon name="more" size={16} className="workspace-kebab" />
              </button>
            </div>;
          })}
        </div>}
        {workspaceUnavailable.length > 0 && <div className="workspace-menu-group" role="group" aria-label="Unavailable connections">
          <div className="workspace-menu-heading muted small" aria-hidden="true"><UiLabel>Unavailable connections</UiLabel></div>
          {workspaceUnavailable.map(({ sessionId, profileId, scope }) => {
            const profileName = profiles.find(({ profile }) => profile.id === profileId)?.profile.name ?? 'Unavailable profile';
            const connectionName = scope ? `${profileName} · ${scope.name}` : profileName;
            const busy = connecting[sessionId];
            return <button type="button" role="menuitem" key={sessionId} disabled={busy}
              aria-label={`Retry ${connectionName}`} onClick={async () => {
                if (await connect(sessionId)) close();
              }}>
              <span className="workspace-menu-item">
                <span>{connectionName}</span>
                {connectErrors[sessionId] && <small className="muted">{connectErrors[sessionId]?.message}</small>}
              </span>
              <small className="muted"><UiLabel>{busy ? 'Connecting…' : 'Retry'}</UiLabel></small>
            </button>;
          })}
        </div>}
      </div>
    ))}
    {shown && actions && <div ref={actionsMenu} id="workspace-actions-menu" className="toolbar-menu workspace-actions-menu"
      role="menu" aria-label={`Actions for ${actions.workspace.name}`} onKeyDown={moveFocus}>
      <ContextMenuItem icon="edit" label="Rename" onClick={() => beginForm({ kind: 'rename', workspace: actions.workspace })} />
      <ContextMenuItem icon="copy" label="Duplicate" onClick={() => {
        if (duplicateWorkspace(actions.workspace.id)) closeActions();
      }} />
      <ContextMenuItem icon="delete" label="Delete" destructive onClick={() => beginForm({ kind: 'delete', workspace: actions.workspace })} />
    </div>}
  </div>;
}
