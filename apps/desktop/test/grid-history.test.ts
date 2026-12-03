import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GridHistoryEntry } from '../src/shared/api';
import { addGridHistory, deleteProfileData, loadGridHistory } from '../src/main/store';

const electron = vi.hoisted(() => ({ getPath: vi.fn() }));
vi.mock('electron', () => ({ app: electron }));

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'earthql-grid-history-'));
  electron.getPath.mockReturnValue(directory);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const entry = (i: number): GridHistoryEntry => ({
  id: String(i),
  savedAt: i,
  object: { database: 'db', schema: 'public', name: 'widgets' },
  changes: {
    updates: [{ key: [{ column: 'id', value: '1' }], changes: [{ column: 'label', original: 'old', value: 'new' }] }],
    inserts: [{ label: { kind: 'null' } }],
    deletes: [{ key: [{ column: 'id', value: '3' }] }],
  },
});

it('retains the latest 100 grid saves across connections and returns them newest first by connection', () => {
  expect(loadGridHistory('a')).toEqual([]);
  for (let i = 0; i < 102; i++) addGridHistory(i % 2 ? 'a' : 'b', entry(i));
  expect(loadGridHistory('a')).toEqual(Array.from({ length: 50 }, (_, index) => entry(101 - 2 * index)));
  expect(loadGridHistory('b')).toEqual(Array.from({ length: 50 }, (_, index) => entry(100 - 2 * index)));
});

it('removes only the deleted connection’s grid history', () => {
  addGridHistory('a', entry(1));
  addGridHistory('b', entry(2));
  deleteProfileData('a');
  expect(loadGridHistory('a')).toEqual([]);
  expect(loadGridHistory('b')).toEqual([entry(2)]);
});
