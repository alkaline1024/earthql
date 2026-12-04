import type { ReactNode } from 'react';
import { Kbd, useShortcuts } from './Shortcut';

const paths = {
  open: 'M3 8V5h6l2 2h10v3M3 8v12h16l3-10H7l-3 10',
  history: 'M3.5 14v-2a8.5 8.5 0 1 1 2.5 6M1.5 12l2 2 2-2M12 7.5v5h4',
  data: 'M3 4h18v16H3zM3 9h18M3 14h18M9 9v11m6-11v11',
  structure: 'M4 4h16v16H4zM4 9h16M9 9v11m3-7h5m-5 4h5',
  groups: 'M3 7V4h7l2 3h9v13H3zM3 11h18',
  addGroup: 'M2 7V4h7l2 3h11v13H2zM12 10v7m-3.5-3.5h7',
  removeGroup: 'M2 7V4h7l2 3h11v13H2zM8 14h8',
  edit: 'm5 16-1 4 4-1L20 7l-3-3zM14 7l3 3',
  collapse: 'm8 4 4 4 4-4m-8 16 4-4 4 4',
  expand: 'm8 8 4-4 4 4m-8 8 4 4 4-4',
  import: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  export: 'M12 16V4m-4 4 4-4 4 4M4 16v4h16v-4',
  sql: 'm8 6-5 6 5 6m8-12 5 6-5 6m-3-14-2 16',
  bookmark: 'M6 4h12v16l-6-4-6 4z',
  diagram: 'M3 4h7v6H3zM14 14h7v6h-7zM6.5 10v7H14m3.5-3V7H10',
  pin: 'm14 4 6 6-3 1-3 5H8l-1-1v-6l5-3zM7 16l-4 5',
  paste: 'M8 5H5v16h14V5h-3M8 3h8v5H8zM8 13h8m-8 4h8',
  filter: 'M3 4h18l-7 8v5l-4 3v-8z',
  empty: 'M4 4h16v16H4zM8 12h8',
  null: 'M5 19 19 5M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  path: 'M4 4h5v5H4zM15 15h5v5h-5zM6.5 9v8.5H15',
  default: 'm4 12 5 5L20 6',
  connection: 'M4 10h9v10H4zM10 4h10v10m0-10-8 8',
  create: 'M12 4v16M4 12h16',
  file: 'M5 3h9l5 5v13H5zM14 3v5h5M8 13h8m-8 4h8',
  clone: 'M7 7h13v13H7zM17 7V4H4v13h3m6.5-7v7m-3.5-3.5h7',
  truncate: 'm5 11 8-8 8 8-8 8H9l-6-6zM9 7l8 8M13 19h8',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
  splitLeft: 'M3 4h18v16H3zM10 4v16M6 9v6',
  splitRight: 'M3 4h18v16H3zM14 4v16m4-11v6',
  splitUp: 'M3 4h18v16H3zM3 11h18M8 8h8',
  splitDown: 'M3 4h18v16H3zM3 13h18M8 16h8',
  close: 'm6 6 12 12M18 6 6 18',
  closeOthers: 'M3 4h18v16H3zM10 4v16m3-11 5 5m0-5-5 5',
  closeAll: 'M6 6h14v14H6zM17 3H3v14m7-7 6 6m0-6-6 6',
  refresh: 'M20 10a8 8 0 1 0 0 4m0-9v5h-5',
};

const modernPaths: Partial<Record<keyof typeof paths, string>> = {
  open: 'M3 19V6h7l2 2h8v3m-17 8h16l2-8H6z',
  data: 'M4 5h16v14H4zM4 10h16M10 10v9',
  structure: 'M4 5h16v14H4zM4 10h16m-6 0v9',
  groups: 'M4 19V6h6l2 2h8v11z',
  paste: 'M8 5H5v15h14V5h-3M8 3h8v5H8z',
  sql: 'm9 7-5 5 5 5m6-10 5 5-5 5',
  file: 'M6 3h8l4 4v14H6zM14 3v5h4M9 13h6',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
};

export type ContextMenuIconName = keyof typeof paths;

export function ContextMenuIcon({ name }: { name: ContextMenuIconName }) {
  return <svg className="context-menu-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path className="classic-glyph" d={paths[name]} />
    <path className="modern-glyph" d={modernPaths[name] ?? paths[name]} />
  </svg>;
}

export function ContextMenuItem({ icon, label, onClick, disabled, shortcut, destructive, marker }: {
  icon: ContextMenuIconName; label: string; onClick(): void; disabled?: boolean; shortcut?: string; destructive?: boolean; marker?: ReactNode;
}) {
  const sc = useShortcuts();
  return <button type="button" role="menuitem" className={`context-action-menuitem${destructive ? ' destructive' : ''}`}
    aria-keyshortcuts={shortcut ? sc.aria(shortcut) : undefined} disabled={disabled} onClick={onClick}>
    <span className="context-menu-label"><ContextMenuIcon name={icon} />{marker}<span>{label}</span></span>
    {shortcut && <Kbd id={shortcut} />}
  </button>;
}
