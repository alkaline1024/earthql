import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagramWindowState } from '../src/shared/diagram-window';

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), windows: [] as any[], loadError: false }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { id: mocks.windows.length + 1, setWindowOpenHandler: vi.fn(), getURL: () => 'file://app' });
    show = vi.fn();
    destroyed = false;
    constructor(public options: unknown) { super(); mocks.windows.push(this); }
    loadFile = vi.fn(() => mocks.loadError ? Promise.reject(new Error('load failed')) : Promise.resolve());
    loadURL = vi.fn(() => mocks.loadError ? Promise.reject(new Error('load failed')) : Promise.resolve());
    isDestroyed() { return this.destroyed; }
    close() { this.destroyed = true; this.emit('closed'); }
    destroy() { this.close(); }
    static fromWebContents(sender: { id: number }) { return mocks.windows.find((window) => window.webContents.id === sender.id); }
  }
  return {
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler) },
    shell: { openExternal: vi.fn() },
  };
});

import { registerDiagramWindows } from '../src/main/diagram-windows';

const state: DiagramWindowState = {
  profileId: 'session', source: null, result: null, selected: [], panel: 'source', sidebarWidth: 320, stopped: false, error: '',
};
const call = (name: string, ...args: unknown[]) => mocks.handlers.get(name)!(...args);

afterEach(() => {
  vi.useRealTimers();
  mocks.handlers.clear();
  mocks.windows.length = 0;
  mocks.loadError = false;
});

describe('separate diagram windows', () => {
  it('transfers state only to the new window and waits until it is ready', async () => {
    registerDiagramWindows();
    const opening = call('diagram:openWindow', {}, state);
    const child = mocks.windows[0];
    expect(child.options.webPreferences).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false });
    expect(call('diagram:windowState', { sender: { id: 999 } }).ok).toBe(false);
    expect(call('diagram:windowState', { sender: child.webContents })).toEqual({ ok: true, value: state });
    expect(child.show).not.toHaveBeenCalled();
    expect(call('diagram:windowReady', { sender: child.webContents }).ok).toBe(true);
    expect(await opening).toEqual({ ok: true, value: undefined });
    expect(child.show).toHaveBeenCalledOnce();
    expect(call('diagram:windowState', { sender: child.webContents }).ok).toBe(false);
    expect(call('diagram:closeWindow', { sender: { id: 999 } }).ok).toBe(false);
    expect(call('diagram:closeWindow', { sender: child.webContents }).ok).toBe(true);
    expect(child.destroyed).toBe(true);
  });

  it('transfers table and relationship appearance to the detached window', async () => {
    const customized: DiagramWindowState = { ...state, layout: { positions: {}, offsets: {}, expanded: [], zoomPercent: 100, pan: { x: 0, y: 0 },
      tableAppearance: { orders: { name: 'Sales orders', color: '#e5484d' } }, linkColors: { relationship: '#1f8aad' } } };
    registerDiagramWindows();
    const opening = call('diagram:openWindow', {}, customized);
    const child = mocks.windows[0];
    expect(call('diagram:windowState', { sender: child.webContents }).value.layout).toEqual(customized.layout);
    call('diagram:windowReady', { sender: child.webContents });
    expect(await opening).toEqual({ ok: true, value: undefined });
  });

  it('reports an early close or timeout without losing the original diagram', async () => {
    vi.useFakeTimers();
    registerDiagramWindows();
    const opening = call('diagram:openWindow', {}, state);
    mocks.windows[0].close();
    expect((await opening).error.message).toContain('closed before it opened');
    const timedOut = call('diagram:openWindow', {}, state);
    await vi.advanceTimersByTimeAsync(15000);
    expect((await timedOut).error.message).toContain('did not finish opening');
    expect(mocks.windows[1].destroyed).toBe(true);
  });

  it('surfaces renderer load failures and destroys the incomplete window', async () => {
    registerDiagramWindows();
    mocks.loadError = true;
    const result = await call('diagram:openWindow', {}, state);
    expect(result.error.message).toContain('load failed');
    expect(mocks.windows[0].destroyed).toBe(true);
    expect(call('diagram:windowState', { sender: mocks.windows[0].webContents }).ok).toBe(false);
  });
});
