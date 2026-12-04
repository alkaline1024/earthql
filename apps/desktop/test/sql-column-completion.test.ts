import { CompletionContext } from '@codemirror/autocomplete';
import { MSSQL, MySQL, PostgreSQL, sql, type SQLDialect } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { expect, it, vi } from 'vitest';
import { completeQueryColumns } from '../src/renderer/src/sql-column-completion';

function cursor(text: string, dialect: SQLDialect = MySQL, explicit = false) {
  const pos = text.indexOf('|');
  const state = EditorState.create({ doc: text.replace('|', ''), extensions: sql({ dialect }) });
  return new CompletionContext(state, pos, explicit);
}

const options = {
  driver: 'mysql' as const,
  context: { database: 'demand' },
  schema: { namespaces: { demand: { prepack_actual: ['id', 'amount', 'sale date'], rates: ['id', 'rate'] } }, truncated: false },
};

it('suggests columns before FROM from the table in the current statement', async () => {
  const result = await completeQueryColumns(cursor('SELECT am| FROM prepack_actual; SELECT * FROM rates'), options);
  expect(result?.from).toBe('SELECT '.length);
  expect(result?.options.map(({ label }) => label)).toEqual(['id', 'amount', 'sale date']);
  expect(result?.options.find(({ label }) => label === 'sale date')?.apply).toBe('`sale date`');
});

it('suggests joined columns and narrows qualified completions to the alias', async () => {
  const source = 'FROM prepack_actual AS p JOIN rates r ON p.id = r.id';
  const unqualified = await completeQueryColumns(cursor(`SELECT i| ${source}`), options);
  expect(unqualified?.options.map(({ label }) => label)).toEqual(['id', 'amount', 'sale date', 'rate']);
  const qualified = await completeQueryColumns(cursor(`SELECT r.| ${source}`), options);
  expect(qualified?.options.map(({ label }) => label)).toEqual(['id', 'rate']);
});

it('keeps nested statements separate and leaves table name completion to the SQL source', async () => {
  const nested = await completeQueryColumns(cursor('SELECT * FROM prepack_actual WHERE id IN (SELECT ra| FROM rates)'), options);
  expect(nested?.options.map(({ label }) => label)).toEqual(['id', 'rate']);
  expect(await completeQueryColumns(cursor('SELECT * FROM prepack_act|'), options)).toBeNull();
  expect(await completeQueryColumns(cursor("SELECT 'am|' FROM prepack_actual"), options)).toBeNull();
});

it.each([
  ['postgres', PostgreSQL, { database: 'reports', schema: 'public' }, 'public.ledger'],
  ['mssql', MSSQL, { database: 'reports', schema: 'dbo' }, '[reports].[dbo].[ledger]'],
  ['databricks', MySQL, { catalog: 'reports', schema: 'public' }, 'reports.public.ledger'],
] as const)('loads missing metadata on demand for %s', async (driver, dialect, context, relation) => {
  const loadColumns = vi.fn(async () => ['balance']);
  const result = await completeQueryColumns(cursor(`SELECT ba| FROM ${relation}`, dialect), { driver, context, schema: null, loadColumns });
  expect(result?.options[0].label).toBe('balance');
  expect(loadColumns).toHaveBeenCalledExactlyOnceWith({ ...context, name: 'ledger' });
});
