import { nativeMessage, nativeText } from './app-localization';
import { BrowserWindow, dialog } from 'electron';
import { hasQueryAlertWrite, makeError } from '@earthql/core';
import type { SessionManager } from './sessions';
import { loadProfiles } from './store';
import { queryAlertLevel } from '../shared/query-alerts';

export async function confirmProductionOperation(sessions: SessionManager, sessionId: string, action: string, query?: { sql: string; planOnly?: boolean }): Promise<void> {
  const live = sessions.get(sessionId);
  const profile = loadProfiles().find((item) => item.id === live.profile.id);
  if (!profile) throw makeError('config', 'The connection profile no longer exists.');
  if (query) {
    const level = queryAlertLevel(profile);
    if (level === 'none' || (level === 'writes' && (query.planOnly || !hasQueryAlertWrite(query.sql, profile.driver)))) return;
  } else if (!/prod/i.test(profile.env.name)) return;
  const options = {
    type: 'warning' as const,
    title: nativeText(query ? 'Query alert' : 'Production connection'),
    message: nativeMessage('connection.confirmAction', { action: nativeText(action), name: profile.name }),
    detail: nativeMessage('connection.verifyEnvironment', { environment: profile.env.name }),
    buttons: [nativeText('Cancel'), nativeText('Continue')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  if (result.response !== 1) throw makeError('cancelled', 'Cancelled. No changes were sent to the database.');
  const current = loadProfiles().find((item) => item.id === profile.id);
  if (sessions.get(sessionId) !== live || !current || current.updatedAt !== profile.updatedAt || current.env.name !== profile.env.name || current.queryAlertLevel !== profile.queryAlertLevel) {
    throw makeError('cancelled', 'The connection changed while confirmation was open. Try again.');
  }
}
