import { describe, it, expect } from 'vitest';
import { buildGridUpdates, canEditGridColumn, runGridSave, makeError, type DriverConnection, type ColumnInfo, type TableStructure } from '@earthql/core';
import { mysqlDialect } from '@earthql/driver-mysql';
import { postgresDialect } from '@earthql/driver-postgres';
import { mssqlDialect } from '@earthql/driver-mssql';
import { databricksDialect } from '@earthql/driver-databricks';

const id: ColumnInfo = { name: 'id', type: 'int', kind: 'number', ordinal: 0, nullable: false, defaultValue: null, isPrimaryKey: true };
const json: ColumnInfo = { ...id, name: 'payload', type: 'json', kind: 'json', ordinal: 1, nullable: true, isPrimaryKey: false };
const table = (column = json): TableStructure => ({ object: { database: 'demo', schema: 'public', name: 'items' }, kind: 'table', gridUpdate: true,
  columns: [id, column], columnsStatus: { state: 'ok' }, constraints: [{ name: 'pk', type: 'PRIMARY KEY', columns: ['id'] }],
  constraintsStatus: { state: 'ok' }, indexes: [], indexesStatus: { state: 'empty' } });
const row = (value: string | null, original: string | null = '{"n":9007199254740993}') => ({ key: [{ column: 'id', value: '1' }], changes: [{ column: 'payload', value, original }] });

for (const [dialect, column] of [[postgresDialect, json], [postgresDialect, { ...json, type: 'jsonb' }], [mysqlDialect, json], [mssqlDialect, json], [mssqlDialect, { ...json, type: 'nvarchar(max)', kind: 'text' }]] as const) {
  describe(`${dialect.driver} ${column.type} JSON edits`, () => {
    it('binds exact JSON text and checks the original value for concurrent edits', () => {
      const value = '[9007199254740993,"O\u0027Brien",null]';
      const [stmt] = buildGridUpdates(dialect, table(column), [row(value)]);
      expect(stmt.params!.map((p) => p.value)).toEqual([value, '1', '{"n":9007199254740993}']);
      expect(stmt.sql).not.toContain(value);
      if (dialect.driver === 'postgres') expect(stmt.sql).toContain('"payload"::text COLLATE "C"');
      if (dialect.driver === 'mysql') expect(stmt.sql).toContain('`payload` = CAST(? AS JSON)');
      if (dialect.driver === 'mssql') expect(stmt.sql).toContain('CONVERT(VARBINARY(MAX)');
    });
    it('distinguishes SQL NULL from JSON null', () => {
      const [sqlNull] = buildGridUpdates(dialect, table(column), [row(null)]);
      const [jsonNull] = buildGridUpdates(dialect, table(column), [row('null', null)]);
      expect(sqlNull.sql).toMatch(/SET .+ = NULL WHERE/);
      expect(jsonNull.params![0].value).toBe('null');
      expect(jsonNull.sql).toContain('IS NULL');
    });
    it('reports denied writes without treating them as a successful save', async () => {
      let writes = 0;
      const conn = { dialect, driver: dialect.driver,
        applyGridUpdates: async () => { writes++; throw makeError('permission', 'UPDATE denied'); },
        classifyError: () => ({ category: 'permission', message: 'UPDATE denied' }),
      } as unknown as DriverConnection;
      const result = await runGridSave(conn, table(column), { updates: [row('{}')], inserts: [] });
      expect(writes).toBe(1);
      expect(result).toMatchObject({ status: 'error', error: { category: 'permission' } });
    });
    it('continues rejecting generated columns and tables without update support', () => {
      expect(canEditGridColumn({ ...column, isGenerated: true }, [id])).toBe(false);
      expect(() => buildGridUpdates(dialect, table({ ...column, isGenerated: true }), [row('{}')])).toThrow(/cannot be edited/);
      expect(() => buildGridUpdates(dialect, { ...table(column), gridUpdate: false }, [row('{}')])).toThrow(/Editing requires/);
    });
  });
}

describe('JSON validation and unsupported drivers', () => {
  it('rejects malformed JSON and nonnullable SQL NULL before writing', () => {
    for (const dialect of [postgresDialect, mysqlDialect]) {
      for (const value of ['', '{bad}', 'undefined', '{"a":1,}']) expect(() => buildGridUpdates(dialect, table(), [row(value)])).toThrow(/valid JSON/);
      expect(() => buildGridUpdates(dialect, table({ ...json, nullable: false }), [row(null)])).toThrow(/requires a value/);
      for (const value of ['{}', '[]', 'null', 'false', '42', '"text"']) expect(() => buildGridUpdates(dialect, table(), [row(value)])).not.toThrow();
    }
  });
  it('keeps Databricks updates disabled without enforced transactional primary keys', () => {
    expect(() => buildGridUpdates(databricksDialect, { ...table(), gridUpdate: false }, [row('{}')])).toThrow(/Editing requires/);
  });
});
