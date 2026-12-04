import { BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import type { DiagramWindowState } from '../shared/diagram-window';

export function registerDiagramWindows(): void {
  const pending = new Map<number, { state: DiagramWindowState; ready(): void }>();
  const diagramWindows = new Set<number>();

  ipcMain.handle('diagram:openWindow', async (_event, state: DiagramWindowState) => {
    let child: BrowserWindow | undefined;
    try {
      if (!state || typeof state.profileId !== 'string' || !state.profileId) throw new Error('Invalid diagram state.');
      child = new BrowserWindow({
        width: 1200, height: 800, minWidth: 480, minHeight: 360,
        title: 'ER diagram — EarthQL',
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 16 },
        backgroundColor: '#ffffff',
        show: false,
        webPreferences: {
          preload: path.join(__dirname, '../preload/index.js'),
          contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
        },
      });
      const window = child;
      const id = window.webContents.id;
      diagramWindows.add(id);
      window.once('closed', () => { diagramWindows.delete(id); });
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//.test(url)) void shell.openExternal(url);
        return { action: 'deny' };
      });
      window.webContents.on('will-navigate', (event, url) => {
        if (url !== window.webContents.getURL()) event.preventDefault();
      });
      await new Promise<void>((resolve, reject) => {
        let finished = false;
        const timer = setTimeout(() => finish(new Error('The diagram window did not finish opening.')), 15000);
        const finish = (error?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          pending.delete(id);
          window.removeListener('closed', closed);
          if (error) reject(error); else resolve();
        };
        const closed = () => finish(new Error('The diagram window was closed before it opened.'));
        window.once('closed', closed);
        pending.set(id, { state, ready: () => { window.show(); finish(); } });
        const url = process.env.ELECTRON_RENDERER_URL ? new URL(process.env.ELECTRON_RENDERER_URL) : null;
        if (url) url.searchParams.set('window', 'diagram');
        const loading = url ? window.loadURL(url.toString()) :
          window.loadFile(path.join(__dirname, '../renderer/index.html'), { query: { window: 'diagram' } });
        void loading.catch((failure: unknown) => finish(new Error(`Could not load the diagram window: ${String(failure)}`)));
      });
      return { ok: true, value: undefined };
    } catch (failure) {
      if (child && !child.isDestroyed()) child.destroy();
      return { ok: false, error: { category: 'unknown', message: String((failure as Error)?.message ?? failure) } };
    }
  });

  ipcMain.handle('diagram:windowState', (event) => {
    const state = pending.get(event.sender.id)?.state;
    return state ? { ok: true, value: state } : { ok: false, error: { category: 'unknown', message: 'Diagram window state is unavailable.' } };
  });
  ipcMain.handle('diagram:windowReady', (event) => {
    const entry = pending.get(event.sender.id);
    if (!entry) return { ok: false, error: { category: 'unknown', message: 'Diagram window is no longer opening.' } };
    entry.ready();
    return { ok: true, value: undefined };
  });
  ipcMain.handle('diagram:closeWindow', (event) => {
    if (!diagramWindows.has(event.sender.id)) return { ok: false, error: { category: 'unknown', message: 'Not a diagram window.' } };
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return { ok: false, error: { category: 'unknown', message: 'Diagram window is unavailable.' } };
    window.close();
    return { ok: true, value: undefined };
  });
}
