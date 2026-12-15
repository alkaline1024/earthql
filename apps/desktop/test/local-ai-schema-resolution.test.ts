import { describe, expect, it, vi } from 'vitest';
import type { DriverId, ExecContext } from '@earthql/core';

vi.mock('../src/renderer/src/api', () => ({ api: {} }));

import { aiTableMentions } from '../src/renderer/src/local-ai-table-mentions';
import { resolveLocalAiSchema } from '../src/renderer/src/components/useLocalAiTables';

describe('AI prompt schema resolution', () => {
  it.each<[DriverId, ExecContext, string, string]>([
    ['postgres', { database: 'db', schema: 'public' }, 'public', 'public.orders'],
    ['mysql', { database: 'db' }, 'db', 'db.orders'],
    ['mssql', { database: 'db', schema: 'dbo' }, 'dbo', 'dbo.orders'],
    ['databricks', { catalog: 'cat', schema: 'sales' }, 'sales', 'cat.sales.orders'],
  ])('resolves a discovered %s table and preserves metadata errors', async (driver, context, namespace, token) => {
    const tables = aiTableMentions({ namespaces: { [namespace]: { orders: [] } }, truncated: false }, context, driver);
    const load = vi.fn().mockResolvedValue(['id']);
    const resolved = await resolveLocalAiSchema('use @' + token, tables, null, context, driver, load);
    expect(resolved.text).toBe('use ' + token);
    expect(resolved.schema.namespaces[namespace].orders).toEqual(['id']);
    expect(load).toHaveBeenCalledOnce();
    await expect(resolveLocalAiSchema('use @' + token, tables, null, context, driver,
      vi.fn().mockRejectedValue(new Error('Permission denied')))).rejects.toThrow('Permission denied');
  });
});
