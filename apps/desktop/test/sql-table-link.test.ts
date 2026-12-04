import { expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { MSSQL, MySQL, PostgreSQL, sql, type SQLDialect } from '@codemirror/lang-sql';
import type { DriverId, ExecContext } from '@earthql/core';
import { sqlTableAt } from '../src/renderer/src/sql-table-link';

function link(source: string, hovered: string, driver: DriverId, dialect: SQLDialect, context: ExecContext) {
  const state = EditorState.create({ doc: source, extensions: sql({ dialect }) });
  return sqlTableAt(state, source.lastIndexOf(hovered) + 1, driver, context);
}

it('resolves table names in the active MySQL database and on qualified JOINs', () => {
  const source = 'SELECT * FROM prepack_actual p JOIN `other`.`sales details` s ON p.id = s.id';
  expect(link(source, 'prepack_actual', 'mysql', MySQL, { database: 'demand' })?.object)
    .toEqual({ database: 'demand', name: 'prepack_actual' });
  const target = link(source, 'sales details', 'mysql', MySQL, { database: 'demand' })!;
  expect(target.object).toEqual({ database: 'other', name: 'sales details' });
  expect(source.slice(target.from, target.to)).toBe('`other`.`sales details`');
});

it('resolves PostgreSQL, SQL Server and Databricks path shapes', () => {
  expect(link('SELECT * FROM ONLY Sales."CaseSensitive"', 'CaseSensitive', 'postgres', PostgreSQL, { database: 'reports' })?.object)
    .toEqual({ database: 'reports', schema: 'sales', name: 'CaseSensitive' });
  expect(link('SELECT * FROM [warehouse].[dbo].[transactions]', 'transactions', 'mssql', MSSQL, {})?.object)
    .toEqual({ database: 'warehouse', schema: 'dbo', name: 'transactions' });
  expect(link('SELECT * FROM main.default.sales', 'sales', 'databricks', MySQL, { catalog: 'other', schema: 'public' })?.object)
    .toEqual({ catalog: 'main', schema: 'default', name: 'sales' });
});

it('ignores CTE names, columns, table-valued functions and strings', () => {
  const ctx = { database: 'reports', schema: 'public' };
  const source = 'WITH items AS (SELECT * FROM original) SELECT items.id FROM items JOIN public.items r ON r.id = items.id';
  expect(link(source.slice(0, source.indexOf(' JOIN')), 'items', 'postgres', PostgreSQL, ctx)).toBeUndefined();
  expect(link(source.slice(0, source.indexOf(' r ON')), 'items', 'postgres', PostgreSQL, ctx)?.object)
    .toEqual({ database: 'reports', schema: 'public', name: 'items' });
  expect(link('SELECT EXTRACT(YEAR FROM created_at) FROM sales', 'created_at', 'postgres', PostgreSQL, ctx)).toBeUndefined();
  expect(link('SELECT * FROM generate_series(1, 3)', 'generate_series', 'postgres', PostgreSQL, ctx)).toBeUndefined();
  expect(link("SELECT 'FROM secret_table'", 'secret_table', 'postgres', PostgreSQL, ctx)).toBeUndefined();
});
