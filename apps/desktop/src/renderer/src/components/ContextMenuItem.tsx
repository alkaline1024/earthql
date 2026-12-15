import { UiLabel } from './LocalizedText';
import type { ReactNode } from 'react';
import { Kbd, useShortcuts } from './Shortcut';

import { MaterialIcon, type MaterialIconName } from './MaterialIcon';

export type ContextMenuIconName = MaterialIconName;

export function ContextMenuIcon({ name }: { name: ContextMenuIconName }) {
  return <MaterialIcon className="context-menu-icon" name={name} />;
}

export function ContextMenuItem({ icon, label, onClick, disabled, shortcut, destructive, marker }: {
  icon: ContextMenuIconName; label: string; onClick(): void; disabled?: boolean; shortcut?: string; destructive?: boolean; marker?: ReactNode;
}) {
  const sc = useShortcuts();
  return <button type="button" role="menuitem" className={`context-action-menuitem${destructive ? ' destructive' : ''}`}
    aria-keyshortcuts={shortcut ? sc.aria(shortcut) : undefined} disabled={disabled} onClick={onClick}>
    <span className="context-menu-label"><ContextMenuIcon name={icon} />{marker}<span><UiLabel>{label}</UiLabel></span></span>
    {shortcut && <Kbd id={shortcut} />}
  </button>;
}
