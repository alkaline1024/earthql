import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasQueryAlertWrite, type ConnectionProfile, type DriverId } from '@earthql/core';
import { confirmProductionOperation } from '../src/main/production-guard';
import type { SessionManager } from '../src/main/sessions';

const mocks = vi.hoisted(() => ({ load: vi.fn(), show: vi.fn() }));
vi.mock('../src/main/store', () => ({ loadProfiles: mocks.load }));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: { showMessageBox: mocks.show },
}));

const base = {
  id: 'orders', name: 'Orders', env: { name: 'Production', color: '#a00' }, createdAt: 1, updatedAt: 1, driver: 'postgres',
} as ConnectionProfile;
const session = { profile: base };
const sessions = { get: () => session } as unknown as SessionManager;

beforeEach(() => {
  mocks.show.mockReset().mockResolvedValue({ response: 1 });
  mocks.load.mockReturnValue([base]);
});

describe('connection query alert levels', () => {
  it('retains the old default and lets an explicit setting override the environment', async () => {
    await confirmProductionOperation(sessions, base.id, 'Run SQL', { sql: 'SELECT 1' });
    expect(mocks.show).toHaveBeenCalledTimes(1);
    mocks.load.mockReturnValue([{ ...base, queryAlertLevel: 'none' }]);
    await confirmProductionOperation(sessions, base.id, 'Run SQL', { sql: 'DELETE FROM t' });
    expect(mocks.show).toHaveBeenCalledTimes(1);
    mocks.load.mockReturnValue([{ ...base, env: { ...base.env, name: 'Local' }, queryAlertLevel: 'all' }]);
    await confirmProductionOperation(sessions, base.id, 'Run SQL', { sql: 'SELECT 1' });
    expect(mocks.show).toHaveBeenCalledTimes(2);
  });

  it('prompts once for a mixed batch at writes level and respects cancel', async () => {
    mocks.load.mockReturnValue([{ ...base, queryAlertLevel: 'writes' }]);
    await confirmProductionOperation(sessions, base.id, 'Run SQL', { sql: "SELECT 'DELETE'; SELECT 1" });
    await confirmProductionOperation(sessions, base.id, 'Explain SQL', { sql: 'UPDATE t SET a = 2', planOnly: true });
    expect(mocks.show).not.toHaveBeenCalled();
    mocks.show.mockResolvedValue({ response: 0 });
    await expect(confirmProductionOperation(sessions, base.id, 'Run SQL', {
      sql: 'SELECT 1; WITH ids AS (SELECT 1) DELETE FROM t; INSERT INTO t VALUES (1)',
    })).rejects.toMatchObject({ category: 'cancelled' });
    expect(mocks.show).toHaveBeenCalledTimes(1);
  });

  it.each<DriverId>(['postgres', 'mysql', 'mssql', 'databricks'])('classifies batches for %s without connecting', (driver) => {
    expect(hasQueryAlertWrite("SELECT 'CREATE; UPDATE' /* DELETE */; SELECT 1", driver)).toBe(false);
    expect(hasQueryAlertWrite("WITH c AS (SELECT 'INSERT') SELECT * FROM c", driver)).toBe(false);
    for (const statement of ['CREATE TABLE t (id INT)', 'INSERT INTO t VALUES (1)', 'UPDATE t SET id = 2', 'DELETE FROM t']) {
      expect(hasQueryAlertWrite(`SELECT 1; -- next\n${statement}`, driver)).toBe(true);
    }
    expect(hasQueryAlertWrite('DROP TABLE t', driver)).toBe(false);
  });

  it('handles SQL Server batches, PostgreSQL CTEs and locking reads', () => {
    expect(hasQueryAlertWrite('SELECT 1\nGO\nUPDATE t SET id = 2', 'mssql')).toBe(true);
    expect(hasQueryAlertWrite('WITH removed AS (DELETE FROM t RETURNING *) SELECT * FROM removed', 'postgres')).toBe(true);
    expect(hasQueryAlertWrite('SELECT * FROM t FOR NO KEY UPDATE', 'postgres')).toBe(false);
    expect(hasQueryAlertWrite('SELECT $$DELETE FROM t$$ /* comment /* UPDATE */ DELETE */', 'postgres')).toBe(false);
    expect(hasQueryAlertWrite('SELECT id INTO new_table FROM t', 'mssql')).toBe(true);
  });
});
