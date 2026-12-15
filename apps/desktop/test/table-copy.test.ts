import { describe, expect, it, vi } from 'vitest';
import type { DriverId } from '@earthql/core';
import type { SessionManager } from '../src/main/sessions';
import { transferTables } from '../src/main/table-copy';

const { copyMysqlTables } = vi.hoisted(() => ({ copyMysqlTables: vi.fn() }));
vi.mock('@earthql/driver-mysql', () => ({ copyMysqlTables }));

const request = { sourceId: 'source', sourceDatabase: 'prod', targetId: 'destination', targetDatabase: 'dev', tables: ['orders', 'payments'] };

function sessions(sourceDriver: DriverId = 'mysql', targetDriver: DriverId = 'mysql') {
  const source = { scope: undefined as { kind: 'database'; name: string } | undefined, profile: { id: 'p1' }, conn: { driver: sourceDriver } };
  const target = { scope: undefined as { kind: 'database'; name: string } | undefined, profile: { id: 'p2' }, conn: { driver: targetDriver } };
  return { source, target, manager: { get: vi.fn((id) => id === 'source' ? source : target) } as unknown as SessionManager };
}

describe('direct table copy', () => {
  it.each(['postgres', 'mssql', 'databricks'] as const)('rejects %s as either endpoint before requesting write approval', async (driver) => {
    const confirm = vi.fn();
    await expect(transferTables(sessions(driver).manager, request, confirm)).rejects.toThrow('supports MySQL to MySQL');
    await expect(transferTables(sessions('mysql', driver).manager, request, confirm)).rejects.toThrow('supports MySQL to MySQL');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('validates the chosen tables and scoped destination before calling the driver', async () => {
    const { manager, target } = sessions();
    const confirm = vi.fn();
    await expect(transferTables(manager, { ...request, tables: ['orders', 'orders'] }, confirm)).rejects.toThrow('Choose tables');
    target.scope = { kind: 'database', name: 'other' };
    await expect(transferTables(manager, request, confirm)).rejects.toThrow('within the connection scope');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('checks in read-only mode and only enables writes after destination approval', async () => {
    const { manager, source, target } = sessions();
    const confirm = vi.fn(async () => undefined);
    copyMysqlTables.mockResolvedValueOnce(0).mockResolvedValueOnce(10);
    await expect(transferTables(manager, request)).resolves.toBe(0);
    expect(copyMysqlTables).toHaveBeenLastCalledWith(source.conn, target.conn, request, false);
    await expect(transferTables(manager, request, confirm)).resolves.toBe(10);
    expect(confirm).toHaveBeenCalledWith('destination');
    expect(copyMysqlTables).toHaveBeenLastCalledWith(source.conn, target.conn, request, true);
  });

  it('does not call the driver when destination approval is declined', async () => {
    copyMysqlTables.mockClear();
    const confirm = vi.fn().mockRejectedValue(new Error('cancelled'));
    await expect(transferTables(sessions().manager, request, confirm)).rejects.toThrow('cancelled');
    expect(copyMysqlTables).not.toHaveBeenCalled();
  });
});
