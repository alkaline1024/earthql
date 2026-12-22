import { describe, expect, it } from 'vitest';
import { mysqlDialect } from '@earthql/driver-mysql';
import { mssqlDialect } from '@earthql/driver-mssql';
import { databricksDialect } from '@earthql/driver-databricks';
import { postgresDialect } from '@earthql/driver-postgres';
import { csvRecord, decodeImport, inferImportType, importedBinaryHex, importInsertStatement, jsonRecord, parseImport, safeFileName, sqlValue, structureSql } from '../src/main/table-file-formats';
import { matchImportColumns } from '../src/renderer/src/table-import-mapping';
import { tableFileName } from '../src/renderer/src/table-file-name';
import type { TableExportOptions } from '../src/shared/api';
import { kindFromTypeName, type InsertSpec, type TableStructure } from '@earthql/core';

export const options: TableExportOptions = { format: 'csv', suggestedName: 'test', delimiter: ',', quote: 'needed', lineBreak: '\n', decimal: '.', headers: true, nullToEmpty: true, replaceLineBreaks: false, bom: true, gzip: false };
describe('table transfer formats', () => {
  it('round trips quoted CSV fields, line breaks, NULL and Thai text', () => {
    const csv = csvRecord(['name', 'value'], options) + csvRecord(['ไทย, "quoted"\nnext', ''], options);
    expect(parseImport(csv, 'csv', { delimiter: ',', headers: true })).toEqual({ columns: ['name', 'value'], rows: [['ไทย, "quoted"\nnext', '']] });
    expect(csvRecord([null, ''], options)).toBe(',""\n');
    expect(csvRecord(['1.25', 'a\nb'], { ...options, decimal: ',', delimiter: ';', replaceLineBreaks: true }, [true, false])).toBe('1,25;a b\n');
  });
  it('distinguishes NULL, empty text and literal NULL even with custom separators and quotes', () => {
    for (const nullToEmpty of [true, false]) {
      const config: TableExportOptions = { ...options, delimiter: '|', quoteCharacter: "'", lineBreak: '\r', nullToEmpty };
      const csv = csvRecord(['NULL', 'b', 'c', 'd'], config) + csvRecord([null, '', 'NULL', "a'b|c"], config);
      expect(parseImport(csv, 'csv', { delimiter: '|', headers: true, quoteCharacter: "'" })).toEqual({
        columns: ['NULL', 'b', 'c', 'd'], rows: [[null, '', 'NULL', "a'b|c"]],
      });
    }
    expect(parseImport('id\n\n""\nNULL\n"NULL"\n', 'csv', { delimiter: ',', headers: true }).rows).toEqual([[null], [''], [null], ['NULL']]);
    expect(parseImport('id\nNULL\n', 'csv', { delimiter: ',', headers: true, csvNulls: 'none' }).rows).toEqual([['NULL']]);
    expect(() => parseImport('x,y', 'csv', { delimiter: ',', headers: false, quoteCharacter: ',' })).toThrow();
  });
  it('decodes legacy file encodings and rejects invalid UTF-8', () => {
    expect(decodeImport(Uint8Array.from([0x63, 0x61, 0x66, 0xe9]), 'windows-1252')).toBe('café');
    expect(() => decodeImport(Uint8Array.from([0xff]), 'utf-8')).toThrow();
  });
  it('matches by name before position and handles case differences without duplicate targets', () => {
    const targetColumns = ['id', 'Name', 'address'].map((name) => ({ name, type: 'TEXT', nullable: true, generated: false }));
    expect(matchImportColumns(['name', 'id', 'street'], targetColumns, 'name-order-insensitive')).toEqual({ name: 'Name', id: 'id', street: 'address' });
    expect(matchImportColumns(['Name', 'unknown'], targetColumns, 'name')).toEqual({ Name: 'Name', unknown: '' });
    expect(matchImportColumns(['a', 'b'], targetColumns, 'order')).toEqual({ a: 'id', b: 'Name' });
  });
  it.each([mysqlDialect, postgresDialect, mssqlDialect, databricksDialect])('infers safe column types for $driver', (dialect) => {
    expect(inferImportType(['9223372036854775807', null], dialect.driver)).toBe('BIGINT');
    expect(inferImportType(['1.2345', '99.9'], dialect.driver)).toBe('DECIMAL(6,4)');
    expect(inferImportType(['00123', '00234'], dialect.driver)).toMatch(/TEXT|STRING|NVARCHAR/);
    expect(inferImportType(['ไทย', 'a'], dialect.driver)).toMatch(/TEXT|STRING|NVARCHAR/);
  });
  it.each([mysqlDialect, postgresDialect, mssqlDialect, databricksDialect])('generates supported conflict modes for $driver', (dialect) => {
    const object = { database: 'demo', schema: 'public', name: 't' };
    const columns = [{ name: 'id', type: 'BIGINT', kind: 'number' }, { name: 'name', type: 'TEXT', kind: 'text' }] as const;
    const spec: InsertSpec = { object, columns: [...columns], rows: [{ id: { kind: 'value', value: '1' }, name: { kind: 'value', value: 'Alice' } }] };
    const structure = { columns: [{ ...columns[0], isPrimaryKey: true }, columns[1]], constraints: [] } as unknown as TableStructure;
    expect(importInsertStatement(spec, structure, dialect, 'stop')).toEqual(dialect.buildInsert(spec));
    if (dialect.driver === 'mysql') {
      expect(importInsertStatement(spec, structure, dialect, 'update').sql).toContain('ON DUPLICATE KEY UPDATE');
      expect(importInsertStatement(spec, structure, dialect, 'replace').sql).toMatch(/^REPLACE INTO/);
    } else if (dialect.driver === 'postgres') {
      expect(importInsertStatement(spec, structure, dialect, 'update').sql).toContain('ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name"');
      expect(() => importInsertStatement(spec, { ...structure, columns: [] }, dialect, 'update')).toThrow();
      expect(() => importInsertStatement(spec, structure, dialect, 'replace')).toThrow();
    } else {
      expect(() => importInsertStatement(spec, structure, dialect, 'update')).toThrow();
      expect(() => importInsertStatement(spec, structure, dialect, 'replace')).toThrow();
    }
  });
  it('rejects duplicate CSV headers and preserves JSON numeric precision and null', () => {
    expect(() => parseImport('x,x\n1,2', 'csv', { delimiter: ',', headers: true })).toThrow();
    expect(parseImport('[{"id":9223372036854775807,"value":1.234567890123456789,"flag":true,"missing":null}]', 'json', { delimiter: ',', headers: true })).toMatchObject({ rows: [['9223372036854775807', '1.234567890123456789', 'true', null]] });
    expect(() => parseImport('{"x":1}', 'json', { delimiter: ',', headers: true })).toThrow();
  });
  it.each([mysqlDialect, postgresDialect, mssqlDialect, databricksDialect])('round trips binary exports through hexadecimal bindings for $driver', (dialect) => {
    const columns = [{ name: 'data', type: 'BINARY', kind: 'binary' as const }];
    const value = { $binary: '00ff41', bytes: 3 };
    const json = '[' + jsonRecord(columns, [value]) + ']';
    const parsed = parseImport(json, 'json', { delimiter: ',', headers: true });
    const hex = importedBinaryHex(parsed.rows[0][0]!);
    expect(hex).toBe('00ff41');
    expect(importedBinaryHex(JSON.stringify(value))).toBe(hex);
    expect(() => importedBinaryHex('0xFG')).toThrow();
    const spec: InsertSpec = { object: { name: 't' }, columns, hexBinary: true, rows: [{ data: { kind: 'value', value: hex } }] };
    const statement = dialect.buildInsert(spec);
    expect(statement.sql).toMatch(/UNHEX|decode|CONVERT\(VARBINARY/i);
    expect(statement.params).toEqual([{ value: hex }]);
    expect(statement.errors).toEqual([]);
  });
  it.each([postgresDialect, mssqlDialect])('preserves explicitly imported identity values for $driver', (dialect) => {
    const columns = [{ name: 'id', type: 'BIGINT', kind: 'number' as const }];
    const spec: InsertSpec = { object: { name: 't' }, columns, rows: [{ id: { kind: 'value', value: '23' } }] };
    const structure = { columns: [{ ...columns[0], isIdentity: true }], constraints: [] } as unknown as TableStructure;
    const result = importInsertStatement(spec, structure, dialect, 'stop');
    expect(result.sql).toContain(dialect.driver === 'postgres' ? 'OVERRIDING SYSTEM VALUE' : 'SET IDENTITY_INSERT');
    expect(result.params).toEqual([{ value: '23' }]);
  });
  it('classifies binary and long text values independently from numeric values', () => {
    expect(kindFromTypeName('bytea')).toBe('binary');
    expect(kindFromTypeName('longblob')).toBe('binary');
    expect(kindFromTypeName('longtext')).toBe('text');
    expect(kindFromTypeName('bigint unsigned')).toBe('number');
  });
  it('uses the numeric and binary representations emitted by TablePlus without rounding', () => {
    const columns = [
      { name: 'id', type: 'BIGINT', kind: 'number' as const },
      { name: 'amount', type: 'DECIMAL(38,18)', kind: 'number' as const },
      { name: 'binary', type: 'VARBINARY', kind: 'binary' as const },
      { name: 'empty', type: 'VARBINARY', kind: 'binary' as const },
    ];
    const row = ['9223372036854775807', '12345678901234567890.123456789012345678', { $binary: '00ff', bytes: 2, truncated: false }, { $binary: '', bytes: 0, truncated: false }];
    const json = jsonRecord(columns, row);
    expect(json).toContain('"id":9223372036854775807,"amount":12345678901234567890.123456789012345678');
    expect(json).toContain('"binary":"X\'00ff\'","empty":""');
    expect(parseImport('[' + json + ']', 'json', { delimiter: ',', headers: true }).rows[0]).toEqual(['9223372036854775807', '12345678901234567890.123456789012345678', "X'00ff'", '']);
    expect(importedBinaryHex("X'00ff'")).toBe('00ff');
    expect(importedBinaryHex('')).toBe('');
    expect(sqlValue({ $binary: '', bytes: 0, truncated: false }, undefined, mysqlDialect)).toBe("X''");
  });
  it('does not lose dangerous property names when serializing JSON rows', () => {
    expect(JSON.parse(jsonRecord([{ name: '__proto__', type: 'text', kind: 'text' }], ['safe']))).toEqual(JSON.parse('{"__proto__":"safe"}'));
  });
  it('escapes SQL literals and rejects truncated binary values', () => {
    expect(sqlValue("O'Brien", undefined, mysqlDialect)).toBe(mysqlDialect.stringLiteral("O'Brien"));
    expect(sqlValue(null, undefined, mysqlDialect)).toBe('NULL');
    expect(sqlValue('123.45', { type: 'DECIMAL(20,2)' } as any, mysqlDialect)).toBe('123.45');
    expect(() => sqlValue({ $binary: 'ab', bytes: 200, truncated: true }, undefined, mysqlDialect)).toThrow();
  });
  it('refuses an incomplete generated/identity structure', () => {
    const structure = { object: { name: 't' }, columnsStatus: { state: 'ok' }, columns: [{ name: 'id', type: 'int', isIdentity: true }], constraints: [], indexes: [], constraintsStatus: { state: 'ok' }, indexesStatus: { state: 'ok' } } as unknown as TableStructure;
    expect(() => structureSql(structure, postgresDialect)).toThrow();
  });
  it('uses local calendar parts for file patterns and sanitizes path separators', () => {
    const name = tableFileName('{database}_{table}_{year}-{month}-{day}_{hour}-{minute}-{second}', { connection: 'Local', object: { database: 'demo', name: 'a/b' }, tag: 'test' }, new Date(2026, 10, 25, 9, 7, 3));
    expect(name).toBe('demo_a_b_2026-11-25_09-07-03');
    expect(safeFileName('../../path:name')).not.toContain('/');
  });
});
