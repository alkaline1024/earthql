import { BrowserWindow, dialog, shell } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SaveSqlFileResult } from '../shared/api';

const savedDiagrams = new Set<string>();
const signature = [137, 80, 78, 71, 13, 10, 26, 10];

export async function saveDiagramPng(data: Uint8Array): Promise<SaveSqlFileResult> {
  if (!(data instanceof Uint8Array) || data.byteLength > 64_000_000 ||
    signature.some((byte, index) => data[index] !== byte)) throw new Error('Invalid PNG image.');
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showSaveDialog(win, {
    title: 'Export ER diagram',
    defaultPath: path.join(os.homedir(), 'Downloads', 'er-diagram.png'),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return { status: 'dialog-cancelled' };
  await fs.writeFile(res.filePath, data);
  savedDiagrams.add(res.filePath);
  return { status: 'ok', path: res.filePath };
}

export async function openDiagramPng(file: string): Promise<void> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !savedDiagrams.has(file)) {
    throw new Error('Only exported diagram files can be opened.');
  }
  if (path.extname(file).toLowerCase() !== '.png') throw new Error('The exported file must have a .png extension to open it.');
  if (!(await fs.lstat(file)).isFile()) throw new Error('The exported diagram is not a regular file.');
  const handle = await fs.open(file, 'r');
  try {
    const header = Buffer.alloc(signature.length);
    await handle.read(header, 0, header.length, 0);
    if (signature.some((byte, index) => header[index] !== byte)) throw new Error('The exported file is no longer a PNG image.');
  } finally {
    await handle.close();
  }
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
}
