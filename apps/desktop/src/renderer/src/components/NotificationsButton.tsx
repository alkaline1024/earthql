import { useAppLanguage } from '../app-language';
import { formatAppNotice, localizeUiText } from '../../../shared/ui-labels';
import { UiLabel } from './LocalizedText';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Spinner } from './common';
import { useApp } from '../store';

export function NotificationsButton() {
  const language = useAppLanguage((state) => state.language);
  const notifications = useApp((state) => state.notifications);
  const markRead = useApp((state) => state.markNotificationsRead);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = notifications.filter((entry) => entry.status === 'running' || entry.status === 'stopping').length;
  const unread = notifications.filter((entry) => !entry.read).length;

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div className="notification-control no-drag" ref={root} onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" className="btn small" ref={trigger}
        aria-expanded={open} aria-controls="notification-panel"
        onClick={() => {
          if (!open) markRead();
          setOpen(!open);
        }}>
        <MaterialIcon name="notifications" size={14} />
        {active > 0 && <Spinner />}
        <UiLabel>Notifications</UiLabel> {unread > 0 && <span className="notification-count" aria-label={localizeUiText(language, `${unread} unread`)}>{unread}</span>}
      </button>
      {open && <section id="notification-panel" className="notification-panel" aria-label={localizeUiText(language, 'Notifications')}>
        <h2><UiLabel>Notifications</UiLabel></h2>
        {notifications.length === 0 ? <p className="muted"><UiLabel>No notifications yet.</UiLabel></p> : <ul>
          {notifications.map((entry) => <li key={entry.id}>
            <div className="row"><b><UiLabel>{entry.category}</UiLabel></b><span className="spacer" /><time className="muted" dateTime={new Date(entry.timestamp).toISOString()}>
              {new Date(entry.timestamp).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}
            </time></div>
            <div className="notification-message">{entry.status === 'running' || entry.status === 'stopping' ? <Spinner /> : null}{formatAppNotice(language, entry.text)}</div>
            {entry.stop && <button className="btn small" disabled={entry.status === 'stopping'} onClick={() => void entry.stop?.()}><UiLabel>{entry.status === 'stopping' ? 'Stopping…' : 'Stop'}</UiLabel></button>}
            {entry.path && <button className="btn small" onClick={() => void api.revealFile(entry.path!).catch((error) => useApp.getState().toast('error', String(error)))}><UiLabel>{/Mac/.test(navigator.platform) ? 'Open in Finder' : 'Open in Folder'}</UiLabel></button>}
          </li>)}
        </ul>}
      </section>}
    </div>
  );
}
