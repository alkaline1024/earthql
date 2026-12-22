import { describe, expect, it, vi } from 'vitest';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { SQL_EDITOR_DIALECTS } from '../src/renderer/src/sql-dialects';
import { sql } from '@codemirror/lang-sql';
import { isReadOnlyStatement, makeError, type DriverConnection, type DriverModule, type CursorChunk, type StatementInput, type ExecContext } from '@earthql/core';
import { postgresDriver } from '@earthql/driver-postgres';
import { mysqlDriver } from '@earthql/driver-mysql';
import { mssqlDriver } from '@earthql/driver-mssql';
import { databricksDriver } from '@earthql/driver-databricks';
import { distinctColumnCount, distinctColumnValues } from '../src/main/column-suggestions';
import { parseColumnSuggestions, suggestionsFor } from '../src/shared/column-suggestions';
import { completeQueryValues, suggestionSqlLiteral } from '../src/renderer/src/sql-value-completion';
import { cleanBackupStorage } from '../src/shared/app-backup';
import { reloadColumnSuggestions, saveColumnSuggestions, useColumnSuggestions } from '../src/renderer/src/column-suggestions';

const records = [{ column: 'company_code', values: ['DUYTAN', 'BATICO', "O'Brien", ''] }];
const object = { catalog: 'demo', database: 'demo', schema: 'public', name: 'company' };
const drivers = [postgresDriver, mysqlDriver, mssqlDriver, databricksDriver];

function mockConnection(driver: DriverModule, chunks: CursorChunk[]) {
  const fetch = vi.fn(async (_maxRows: number) => chunks.shift()!);
  const close = vi.fn(async () => undefined);
  const openCursor = vi.fn((_statement: StatementInput, _context: ExecContext) => ({ fetch, close, cancel: vi.fn() }));
  const conn = { driver: driver.id, dialect: driver.dialect, openCursor } as unknown as DriverConnection;
  return { conn, fetch, close, openCursor };
}

function complete(driver: DriverModule, source: string) {
  const pos = source.indexOf('|');
  const state = EditorState.create({ doc: source.replace('|', ''), extensions: sql({ dialect: SQL_EDITOR_DIALECTS[driver.id] }) });
  const completion = completeQueryValues(new CompletionContext(state, pos, false), driver.id, records);
  return { completion, state, pos };
}

it('validates, deduplicates and looks up local suggestions by column name', () => {
  expect(parseColumnSuggestions(null)).toEqual([]);
  expect(suggestionsFor(parseColumnSuggestions(JSON.stringify([{ column: 'Company_Code', values: ['DUYTAN', 'DUYTAN', ''] }])), 'company_code')).toEqual(['DUYTAN', '']);
  expect(() => parseColumnSuggestions(JSON.stringify([{ column: 'x', values: [3] }]))).toThrow();
  expect(() => parseColumnSuggestions(JSON.stringify([{ column: 'x', values: [] }, { column: 'X', values: [] }]))).toThrow();
  expect(cleanBackupStorage('columnSuggestions', { 'earthql.columnSuggestions': JSON.stringify(records) })).toEqual({ 'earthql.columnSuggestions': JSON.stringify(records) });
});

it('creates, renames, edits and deletes suggestions locally, and rehydrates after restore', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
  try {
    reloadColumnSuggestions();
    saveColumnSuggestions(undefined, records[0]);
    expect(useColumnSuggestions.getState().records).toEqual(records);
    expect(() => saveColumnSuggestions(undefined, { column: 'COMPANY_CODE', values: [] })).toThrow('already exist');
    saveColumnSuggestions('company_code', { column: 'company', values: ['DUYTAN', 'CONIMEX', 'CONIMEX'] });
    expect(useColumnSuggestions.getState().records).toEqual([{ column: 'company', values: ['DUYTAN', 'CONIMEX'] }]);
    saveColumnSuggestions('company');
    expect(useColumnSuggestions.getState().records).toEqual([]);
    storage.set('earthql.columnSuggestions', JSON.stringify(records));
    reloadColumnSuggestions();
    expect(useColumnSuggestions.getState().records).toEqual(records);
    const previous = useColumnSuggestions.getState().records;
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(records), setItem: () => { throw new Error('Quota exceeded'); } });
    expect(() => saveColumnSuggestions('company_code', { column: 'company_code', values: ['new'] })).toThrow('Quota exceeded');
    expect(useColumnSuggestions.getState().records).toEqual(previous);
  } finally {
    vi.unstubAllGlobals();
    useColumnSuggestions.setState({ records: [] });
  }
});

describe.each(drivers)('$id column suggestion support', (driver) => {
  it('counts distinct non-null values with quoted identifiers and closes the cursor', async () => {
    const { conn, close, openCursor } = mockConnection(driver, [{ columns: [], rows: [['9007199254740993']], done: true }]);
    const column = 'company_code';
    expect(await distinctColumnCount(conn, object, column)).toBe('9007199254740993');
    const query = openCursor.mock.calls[0][0];
    expect(query.sql).toContain(`SELECT DISTINCT ${driver.dialect.quoteIdent(column)}`);
    expect(query.sql).toContain(`FROM ${driver.dialect.qualify(object)}`);
    expect(query.sql).toContain('IS NOT NULL');
    expect(isReadOnlyStatement(query.sql, driver.id)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it('loads a bounded, ordered list, keeps empty values and deduplicates across batches', async () => {
    const { conn, close, fetch, openCursor } = mockConnection(driver, [
      { columns: [], rows: [[''], ['BATICO']], done: false },
      { columns: [], rows: [['BATICO'], ['DUYTAN']], done: true },
    ]);
    const column = 'company_code';
    expect(await distinctColumnValues(conn, object, column, 4)).toEqual(['', 'BATICO', 'DUYTAN']);
    expect(fetch.mock.calls).toEqual([[4], [2]]);
    const query = openCursor.mock.calls[0][0];
    expect(query.sql).toContain('ORDER BY');
    expect(query.sql).toMatch(/LIMIT 4 OFFSET 0|FETCH NEXT 4 ROWS ONLY/);
    expect(isReadOnlyStatement(query.sql, driver.id)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    await expect(distinctColumnValues(conn, object, column, 0)).rejects.toThrow();
    expect(openCursor).toHaveBeenCalledOnce();
  });

  it('propagates permission failures and rejects unsupported binary values, closing cursors', async () => {
    const denied = mockConnection(driver, []);
    const error = makeError('permission', 'Denied');
    denied.fetch.mockRejectedValueOnce(error);
    await expect(distinctColumnCount(denied.conn, object, 'company_code')).rejects.toBe(error);
    expect(denied.close).toHaveBeenCalledOnce();
    denied.fetch.mockRejectedValueOnce(error);
    await expect(distinctColumnValues(denied.conn, object, 'company_code', 1)).rejects.toBe(error);
    expect(denied.close).toHaveBeenCalledTimes(2);
    const binary = mockConnection(driver, [{ columns: [], rows: [[{ $binary: 'aa', bytes: 1, truncated: false }]], done: true }]);
    await expect(distinctColumnValues(binary.conn, object, 'company_code', 1)).rejects.toThrow();
    expect(binary.close).toHaveBeenCalledOnce();
  });

  it('suggests values for comparisons, IN lists and qualified columns, and escapes literals', () => {
    for (const source of [
      'SELECT * FROM company WHERE company_code = DU|',
      "SELECT * FROM company WHERE company_code = 'DU|'",
      `SELECT * FROM company c WHERE c.${driver.dialect.quoteIdent('company_code')} IN ('BATICO', 'DU|')`,
    ]) {
      const { completion, state, pos } = complete(driver, source);
      expect(completion?.options.map(({ label }) => label)).toContain('DUYTAN');
      const option = completion!.options.find(({ label }) => label === "O'Brien")!;
      const dispatch = vi.fn();
      if (typeof option.apply === 'function') option.apply({ dispatch } as never, option, completion!.from, pos);
      const spec = dispatch.mock.calls[0][0];
      const next = state.update(spec).state.doc.toString();
      expect(next).toContain(driver.dialect.stringLiteral("O'Brien"));
      expect(next).not.toContain('DU');
    }
    expect(complete(driver, 'SELECT * FROM company WHERE other = DU|').completion).toBeNull();
    expect(complete(driver, 'SELECT * FROM company -- company_code = DU|').completion).toBeNull();
    expect(complete(driver, "SELECT 'company_code = DU|").completion).toBeNull();
    expect(suggestionSqlLiteral("O'Brien\\x", driver.id)).toBe(driver.dialect.stringLiteral("O'Brien\\x"));
  });
});
