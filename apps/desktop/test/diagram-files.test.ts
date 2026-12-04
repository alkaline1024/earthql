import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDiagramPng, saveDiagramPng } from '../src/main/diagram-files';

const mocks = vi.hoisted(() => ({ save: vi.fn(), openPath: vi.fn(), invoke: vi.fn(), expose: vi.fn() }));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => ({}), getAllWindows: () => [] },
  dialog: { showSaveDialog: mocks.save },
  shell: { openPath: mocks.openPath },
  contextBridge: { exposeInMainWorld: mocks.expose },
  ipcRenderer: { invoke: mocks.invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
}));

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
const filename = path.join(os.tmpdir(), `earthql-diagram-${randomUUID()}.png`);

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await fs.rm(filename, { force: true });
});

describe('diagram PNG export', () => {
  it('saves the image chosen in the native dialog and preserves its bytes', async () => {
    mocks.save.mockResolvedValue({ canceled: false, filePath: filename });
    expect(await saveDiagramPng(png)).toEqual({ status: 'ok', path: filename });
    expect(await fs.readFile(filename)).toEqual(Buffer.from(png));
  });

  it('handles cancellation and rejects invalid data before opening a dialog', async () => {
    mocks.save.mockResolvedValue({ canceled: true });
    expect(await saveDiagramPng(png)).toEqual({ status: 'dialog-cancelled' });
    mocks.save.mockClear();
    await expect(saveDiagramPng(new Uint8Array([0]))).rejects.toThrow('Invalid PNG');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('surfaces file write errors', async () => {
    mocks.save.mockResolvedValue({ canceled: false, filePath: path.join(filename, 'missing.png') });
    await expect(saveDiagramPng(png)).rejects.toThrow();
  });

  it('opens only saved PNGs and reports OS and file errors', async () => {
    await expect(openDiagramPng(path.join(os.tmpdir(), `unexported-${randomUUID()}.png`)))
      .rejects.toThrow('Only exported diagram files');
    mocks.save.mockResolvedValue({ canceled: false, filePath: filename });
    await saveDiagramPng(png);
    mocks.openPath.mockResolvedValue('');
    await openDiagramPng(filename);
    expect(mocks.openPath).toHaveBeenCalledWith(filename);
    mocks.openPath.mockResolvedValue('No application available');
    await expect(openDiagramPng(filename)).rejects.toThrow('No application available');
    await fs.writeFile(filename, 'not a PNG');
    await expect(openDiagramPng(filename)).rejects.toThrow('no longer a PNG');
    await fs.rm(filename);
    await expect(openDiagramPng(filename)).rejects.toThrow();
    expect(mocks.openPath).toHaveBeenCalledTimes(2);
  });

  it('does not open a saved file with a non-PNG extension', async () => {
    const other = `${filename}.txt`;
    try {
      mocks.save.mockResolvedValue({ canceled: false, filePath: other });
      await saveDiagramPng(png);
      await expect(openDiagramPng(other)).rejects.toThrow('must have a .png extension');
      expect(mocks.openPath).not.toHaveBeenCalled();
    } finally {
      await fs.rm(other, { force: true });
    }
  });

  it('routes PNG bytes through the preload allowlist', async () => {
    vi.resetModules();
    await import('../src/preload/index');
    vi.stubGlobal('window', { earthqlBridge: mocks.expose.mock.calls[0][1] });
    const { api } = await import('../src/renderer/src/api');
    mocks.invoke.mockResolvedValue({ ok: true, value: { status: 'dialog-cancelled' } });
    expect(await api.saveDiagramPng(png)).toEqual({ status: 'dialog-cancelled' });
    expect(mocks.invoke).toHaveBeenCalledWith('diagram:savePng', png);
    mocks.invoke.mockResolvedValue({ ok: true, value: undefined });
    await api.openDiagramPng(filename);
    expect(mocks.invoke).toHaveBeenCalledWith('diagram:openPng', filename);
    await api.revealFile(filename);
    expect(mocks.invoke).toHaveBeenCalledWith('files:reveal', filename);
  });

  it('routes separate-window state through the preload allowlist', async () => {
    vi.resetModules();
    await import('../src/preload/index');
    vi.stubGlobal('window', { earthqlBridge: mocks.expose.mock.calls[0][1] });
    const { api } = await import('../src/renderer/src/api');
    const state = { profileId: 'session', source: null, result: null, selected: [], panel: 'source' as const, sidebarWidth: 320, stopped: false, error: '' };
    mocks.invoke.mockResolvedValue({ ok: true, value: undefined });
    await api.openDiagramWindow(state);
    expect(mocks.invoke).toHaveBeenCalledWith('diagram:openWindow', state);
    mocks.invoke.mockResolvedValue({ ok: true, value: state });
    expect(await api.diagramWindowState()).toEqual(state);
    expect(mocks.invoke).toHaveBeenCalledWith('diagram:windowState');
  });
});
