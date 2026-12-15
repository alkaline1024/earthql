import { nativeText } from './app-localization';
import { app, BrowserWindow, dialog, ipcMain, type MessageBoxOptions } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { copyFile, lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { downloadUpdate, getUpdateManifest, isNewerVersion, readUpdateRelease, releaseKey, type UpdateRelease } from './update-release';
import type { UpdateStatus } from '../shared/api';

declare const __EARTHQL_UPDATE_PUBLIC_KEY__: string;

const run = promisify(execFile);
const bundleId = 'com.earthql.app';
const plistBuddy = '/usr/libexec/PlistBuddy';
const checkInterval = 30 * 60 * 1000;

async function prepareUpdate(installed: string, release: UpdateRelease, progress: (fraction: number) => void) {
  if (path.extname(installed) !== '.app' || installed !== await realpath(installed) ||
    installed.startsWith('/Volumes/') || installed.includes('/AppTranslocation/')) {
    throw new Error('Move EarthQL.app to Applications and open it from there before updating.');
  }
  const stage = await mkdtemp(path.join(path.dirname(installed), '.earthql-update-')).catch(() => {
    throw new Error('EarthQL cannot write beside the installed app. Move it to a writable Applications folder.');
  });
  try {
    const zip = path.join(stage, release.file);
    const extracted = path.join(stage, 'extracted');
    await downloadUpdate(release, zip, progress);
    await run('/usr/bin/ditto', ['-x', '-k', zip, extracted], { timeout: 120000 });
    const candidate = path.join(extracted, 'EarthQL.app');
    if (!(await lstat(candidate)).isDirectory()) throw new Error('The update archive contains no EarthQL app.');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate], { timeout: 120000 });
    const plist = path.join(candidate, 'Contents', 'Info.plist');
    const read = async (key: string) => (await run(plistBuddy, ['-c', `Print ${key}`, plist])).stdout.trim();
    if (await read('CFBundleIdentifier') !== bundleId || await read('CFBundleShortVersionString') !== release.version) {
      throw new Error('The update bundle does not match the signed EarthQL release.');
    }
    await copyFile(path.join(process.resourcesPath, 'install-update.sh'), path.join(stage, 'install-update.sh'));
    await rm(zip);
    return stage;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function handOffUpdate(installed: string, stage: string) {
  const child = spawn('/bin/bash', [path.join(stage, 'install-update.sh'), String(process.pid), installed, stage, app.getVersion()], {
    cwd: '/',
    detached: true,
    stdio: 'ignore',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

export function createUpdateCheck(beforeRestart: () => Promise<void>, restartFailed: () => void): (() => void) | undefined {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !app.isPackaged || !__EARTHQL_UPDATE_PUBLIC_KEY__) return;
  const key = releaseKey(__EARTHQL_UPDATE_PUBLIC_KEY__);
  let busy = false;
  let restarting = false;
  let available = false;
  let downloadPercent: number | null = null;
  let checking = false;
  let checkGeneration = 0;
  const status = (): UpdateStatus => ({ available, busy, downloadPercent });
  function publish() {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('updates:status', status());
  }
  ipcMain.handle('updates:status', () => ({ ok: true, value: status() }));
  ipcMain.handle('updates:install', () => {
    if (available) void check();
    return { ok: true, value: undefined };
  });

  async function discover() {
    if (busy || restarting || checking) return;
    checking = true;
    const generation = checkGeneration;
    try {
      const release = readUpdateRelease(await getUpdateManifest(), key);
      const newer = isNewerVersion(release.version, app.getVersion());
      if (generation === checkGeneration) {
        available = newer;
        publish();
      }
    } catch (error) {
      console.warn('Automatic update check failed:', error);
    } finally {
      checking = false;
    }
  }
  void discover();
  const timer = setInterval(() => { void discover(); }, checkInterval);
  timer.unref();

  function message(options: MessageBoxOptions) {
    options = {
      ...options,
      message: nativeText(options.message),
      detail: options.detail ? nativeText(options.detail) : undefined,
      buttons: (options.buttons ?? ['OK']).map((button) => nativeText(button)),
    };
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  }

  function progress(value: number) {
    for (const window of BrowserWindow.getAllWindows()) window.setProgressBar(value);
  }

  async function check() {
    if (busy || restarting) return;
    checkGeneration++;
    busy = true;
    publish();
    let stage: string | undefined;
    try {
      const release = readUpdateRelease(await getUpdateManifest(), key);
      available = isNewerVersion(release.version, app.getVersion());
      publish();
      if (!available) {
        await message({ type: 'info', message: 'EarthQL is up to date.', detail: `Installed version ${app.getVersion()}.` });
        return;
      }
      const choice = await message({
        type: 'info', message: `EarthQL ${release.version} is available.`,
        buttons: ['Download Update', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (choice.response !== 0) return;
      progress(2);
      downloadPercent = 0;
      publish();
      const installed = path.resolve(process.resourcesPath, '../..');
      stage = await prepareUpdate(installed, release, (fraction) => {
        progress(fraction);
        const percent = Math.floor(fraction * 100);
        if (percent !== downloadPercent) {
          downloadPercent = percent;
          publish();
        }
      });
      progress(-1);
      downloadPercent = null;
      publish();
      const install = await message({
        type: 'info', message: `EarthQL ${release.version} is ready to install.`,
        detail: 'Save any pending cell edits or SQL before restarting.',
        buttons: ['Restart and Install', 'Cancel'], defaultId: 0, cancelId: 1,
      });
      if (install.response !== 0) return;
      restarting = true;
      await beforeRestart();
      await handOffUpdate(installed, stage);
      stage = undefined;
      app.quit();
    } catch (error) {
      if (restarting) {
        restarting = false;
        restartFailed();
      }
      await message({
        type: 'error', message: 'Could not update EarthQL.',
        detail: error instanceof Error ? error.message.split('\n')[0] : 'Check your connection and try again.',
      });
    } finally {
      progress(-1);
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => undefined);
      downloadPercent = null;
      busy = false;
      publish();
    }
  }

  return () => { void check(); };
}
