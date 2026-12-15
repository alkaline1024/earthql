import { describe, expect, it } from 'vitest';
import type { DriverId, ExecContext } from '@earthql/core';
import { localAiSchema } from '../src/shared/local-ai';
import { activeTableMention, aiTableContainer, aiTableMentions, findAiTableMentions, resolveAiTableMentions } from '../src/renderer/src/local-ai-table-mentions';

describe('Ask AI table mentions', () => {
  it.each<[DriverId, ExecContext, string, string, string]>([
    ['mysql', { database: 'demand' }, 'demand', 'demand.cip_actual', 'database'],
    ['postgres', { database: 'demand', schema: 'public' }, 'public', 'public.cip_actual', 'schema'],
    ['mssql', { database: 'demand', schema: 'dbo' }, 'dbo', 'dbo.cip_actual', 'schema'],
    ['databricks', { catalog: 'demand', schema: 'sales' }, 'sales', 'demand.sales.cip_actual', 'schema'],
  ])('inserts and prioritizes a qualified %s table, with the active container for extra discovery', (driver, context, namespace, token, kind) => {
    const schema = { namespaces: { [namespace]: { cip_actual: ['id', 'amount'], cip_actual_hva: ['id'] } }, truncated: false };
    const tables = aiTableMentions(schema, context, driver);
    expect(findAiTableMentions(tables, 'CIP_ACTUAL')[0].token).toBe(token);
    expect(aiTableContainer(context, driver)).toMatchObject({ kind, name: namespace });
    const resolved = resolveAiTableMentions('รวมยอดจาก @' + token + '.', tables);
    expect(resolved.text).toBe('รวมยอดจาก ' + token + '.');
    expect(resolved.mentions).toHaveLength(1);
    expect(JSON.parse(localAiSchema(schema, context, driver, 'recent rows', resolved.mentions).split('\n')[0]))
      .toEqual({ name: token.split('.'), columns: ['id', 'amount'] });
  });

  it('replaces the current token in the middle of a Thai prompt and ignores email and selections', () => {
    expect(activeTableMention('รวม @cip_actual. วันนี้', 7, 7)).toEqual({ start: 4, end: 15, query: 'ci' });
    expect(activeTableMention('some@domain', 11, 11)).toBeNull();
    expect(activeTableMention('@table', 1, 4)).toBeNull();
  });

  it('round-trips quoted table names and leaves unknown mentions alone', () => {
    const schema = { namespaces: { public: { 'paid orders': [], 'customer."log"': [] } }, truncated: true };
    const tables = aiTableMentions(schema, {}, 'postgres');
    const resolved = resolveAiTableMentions('use @public."paid orders", @public."customer.""log""" and @missing', tables);
    expect(resolved.mentions.map(({ table }) => table)).toEqual(['paid orders', 'customer."log"']);
    expect(resolved.text).toBe('use public."paid orders", public."customer.""log""" and @missing');
  });
});
