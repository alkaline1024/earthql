import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, gunzipSync, gzipSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { mysqlDialect } from '@earthql/driver-mysql';
import { postgresDialect } from '@earthql/driver-postgres';
import { mssqlDialect } from '@earthql/driver-mssql';
import { databricksDialect } from '@earthql/driver-databricks';
import type { SessionManager } from '../src/main/sessions';
import type { TableExportOptions } from '../src/shared/api';
const mocks = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn(), send: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => ({ webContents: { send: mocks.send } }) }, dialog: { showSaveDialog: mocks.save, showOpenDialog: mocks.open } }));
import { cancelTableFileJob, exportTables, importTable, readTableImport, releaseTableImport } from '../src/main/table-files';

const options: TableExportOptions = { format: 'csv', suggestedName: 'test', delimiter: ',', quote: 'needed', lineBreak: '\n', decimal: '.', headers: true, nullToEmpty: true, replaceLineBreaks: false, bom: false, gzip: false };
const object = { database: 'demo', name: 't' };
const item = { object, data: true, structure: false, drop: false };
const structure = { object, kind: 'table', columnsStatus: { state: 'ok' }, columns: [{ name: 'id', type: 'BIGINT', kind: 'number', nullable: false, isPrimaryKey: true, defaultValue: null }, { name: 'name', type: 'text', kind: 'text', nullable: true, defaultValue: null }], indexes: [], constraints: [], constraintsStatus: { state: 'empty' }, indexesStatus: { state: 'empty' } };
let folder: string;
const insert = vi.fn();
const fetchSql = vi.fn();
const closeCursor = vi.fn();
let failFetch = false;
let failCount = false;
let cancelId: string | undefined;
const sessions = {
  get: () => ({ conn: { driver: 'mysql', dialect: mysqlDialect, capabilities: () => ({ insert: true }),
    classifyError: (error: Error) => ({ category: 'permission', message: error.message }),
    openCursor: (statement: {sql: string}, ctx: unknown) => ({
    fetch: async () => {
      if (cancelId) cancelTableFileJob(cancelId);
      if (statement.sql.startsWith('INSERT INTO')) return fetchSql(statement.sql.length, ctx);
      if (statement.sql.startsWith('SELECT COUNT')) {
        if (failCount) throw Error('count failed');
        return { columns: [{ name: 'total_rows', type: 'BIGINT', kind: 'number' }], rows: [['2']], done: true };
      }
      if (failFetch) throw Error('fetch failed');
      if (statement.sql.startsWith('SHOW CREATE')) return { rows: [['t', 'CREATE TABLE `demo`.`t` (`id` bigint, `name` text)']], done: true };
      return { columns: [{ name: 'id', type: 'BIGINT', kind: 'number' }, { name: 'name', type: 'text', kind: 'text' }], rows: [['9223372036854775807', 'ไทย'], ['2', '=SUM(A1:A2)']], done: true };
    }, close: closeCursor, cancel: vi.fn(async () => 'requested'),
  }) } }),
  structure: async () => structure,
  errorFor: (_: unknown, error: Error) => ({ category: 'unknown', message: error.message }),
  insert,
  cancel: vi.fn(),
} as unknown as SessionManager;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'earthql-table-test-'));
  mocks.save.mockImplementation(async () => ({ canceled: false, filePath: path.join(folder, 'output') }));
  insert.mockReset(); insert.mockResolvedValue({ status: 'ok' }); fetchSql.mockReset(); closeCursor.mockReset(); closeCursor.mockResolvedValue(undefined); failFetch = false; failCount = false; cancelId = undefined; mocks.send.mockClear();
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

describe('table file exports', () => {
  it('writes CSV, JSON and compressed SQL containing the real rows', async () => {
    expect((await exportTables(sessions, 'csv', 'p', [item], options)).status).toBe('ok');
    expect(await readFile(path.join(folder, 'output'), 'utf8')).toContain('9223372036854775807,ไทย');
    expect((await exportTables(sessions, 'json', 'p', [item], { ...options, format: 'json' })).status).toBe('ok');
    expect(await readFile(path.join(folder, 'output'), 'utf8')).toContain('"id":9223372036854775807');
    expect((await exportTables(sessions, 'sql', 'p', [{ ...item, structure: true, drop: true }], { ...options, format: 'sql', gzip: true })).status).toBe('ok');
    const sql = gunzipSync(await readFile(path.join(folder, 'output'))).toString('utf8');
    expect(sql).toContain('DROP TABLE IF EXISTS'); expect(sql).toContain('CREATE TABLE'); expect(sql).toContain("VALUES (9223372036854775807, 'ไทย')");
  });
  it('writes real XLSX sheets and keeps formula-looking text and long IDs as text', async () => {
    expect((await exportTables(sessions, 'xlsx', 'p', [item, { ...item, object: { ...object, name: 'other' } }], { ...options, format: 'xlsx' })).status).toBe('ok');
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(path.join(folder, 'output'));
    expect(book.worksheets).toHaveLength(2);
    expect(book.worksheets[0].getCell('A2').value).toBe('9223372036854775807');
    expect(book.worksheets[0].getCell('B3').value).toBe('=SUM(A1:A2)');
  });
  it('exports MySQL children first for DROP and parents first for CREATE and INSERT', async () => {
    const parent = { ...object, name: 'parent' };
    const orderedSessions = {
      ...sessions,
      structure: async (_profile: string, target: typeof object) => ({ ...structure, object: target, constraints: target.name === 't' ? [
        { name: 'fk', type: 'FOREIGN KEY', columns: ['id'], foreignTarget: { object: parent, columns: ['id'] } },
      ] : [] }),
    } as unknown as SessionManager;
    const selected = [object, parent].map((target) => ({ ...item, object: target, structure: true, drop: true }));
    expect((await exportTables(orderedSessions, 'ordered', 'p', selected, { ...options, format: 'sql' })).status).toBe('ok');
    const sql = await readFile(path.join(folder, 'output'), 'utf8');
    expect(sql.split('\n').filter((line) => /^(DROP|CREATE|INSERT)/.test(line)).map((line) => line.split(' (')[0])).toEqual([
      'DROP TABLE IF EXISTS `t`;', 'DROP TABLE IF EXISTS `parent`;',
      'CREATE TABLE `parent`', 'INSERT INTO `parent`', 'INSERT INTO `parent`',
      'CREATE TABLE `t`', 'INSERT INTO `t`', 'INSERT INTO `t`',
    ]);
  });
  it('bundles multiple CSV files into ZIP', async () => {
    const result = await exportTables(sessions, 'zip', 'p', [item, { ...item, object: { ...object, name: 'other' } }], options);
    expect(result.status).toBe('ok');
    const unzipper = await import('unzipper');
    const archive = await unzipper.Open.file(path.join(folder, 'output'));
    expect(archive.files.map((file) => file.path).sort()).toEqual(['demo.other.csv', 'demo.t.csv']);
    expect((await archive.files[0].buffer()).toString('utf8')).toContain('ไทย');
  });
  it.each(['csv', 'json', 'xlsx'] as const)('writes separate %s files and selected fields', async (format) => {
    const other = { ...item, object: { ...object, name: 'other' } };
    const outcome = await exportTables(sessions, format, 'p', [{ ...item, columns: ['name'] }, other], { ...options, format, separateFiles: true });
    expect(outcome.status).toBe('ok');
    const output = path.join(folder, 'output');
    expect((await readdir(output)).sort()).toEqual(['other.' + format, 't.' + format]);
    const file = path.join(output, 't.' + format);
    if (format === 'xlsx') {
      const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file);
      expect(book.worksheets[0].getCell('A1').value).toBe('name');
      expect(book.worksheets[0].getCell('B1').value).toBeNull();
    } else {
      const contents = await readFile(file, 'utf8');
      expect(contents).toContain('ไทย');
      expect(contents).not.toContain('9223372036854775807');
    }
  });
  it('keeps an existing destination intact on failure or cancellation and cleans temporary files', async () => {
    await writeFile(path.join(folder, 'output'), 'existing data');
    failFetch = true;
    expect((await exportTables(sessions, 'fail', 'p', [item], options)).status).toBe('error');
    expect(await readFile(path.join(folder, 'output'), 'utf8')).toBe('existing data');
    failFetch = false; cancelId = 'cancel';
    expect((await exportTables(sessions, 'cancel', 'p', [item], options)).status).toBe('cancelled-by-user');
    expect(await readFile(path.join(folder, 'output'), 'utf8')).toBe('existing data');
    expect(await readdir(folder)).toEqual(['output']);
  });
  it('counts total rows up front and reports rows/total in progress events', async () => {
    expect((await exportTables(sessions, 'total', 'p', [item, { ...item, object: { ...object, name: 'other' } }], options)).status).toBe('ok');
    const events = mocks.send.mock.calls.filter(([channel]) => channel === 'export:progress').map(([, payload]) => payload as { exportId: string; rows: number; total?: number; done: boolean });
    expect(events[0]).toMatchObject({ exportId: 'total', rows: 0, total: 4, done: false });
    expect(events.at(-1)).toMatchObject({ rows: 4, total: 4, done: true });
  });
  it('still exports when counting fails, with an unknown total', async () => {
    failCount = true;
    expect((await exportTables(sessions, 'nocount', 'p', [item], options)).status).toBe('ok');
    expect(await readFile(path.join(folder, 'output'), 'utf8')).toContain('ไทย');
    const events = mocks.send.mock.calls.filter(([channel]) => channel === 'export:progress').map(([, payload]) => payload as { total?: number });
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.total).toBeUndefined();
  });
});

describe('export row counting per driver', () => {
  const object = { database: 'demo', name: 't' };
  const item = { object, data: true, structure: false, drop: false };
  const drivers = [
    { driver: 'postgres', dialect: postgresDialect, count: 'COUNT(*)' },
    { driver: 'mysql', dialect: mysqlDialect, count: 'COUNT(*)' },
    { driver: 'mssql', dialect: mssqlDialect, count: 'COUNT_BIG(*)' },
    { driver: 'databricks', dialect: databricksDialect, count: 'COUNT(*)' },
  ] as const;
  for (const { driver, dialect, count } of drivers) {
    it(`uses ${count} with the ${driver} dialect's qualified name`, async () => {
      const countSqls: string[] = [];
      const driverSessions = {
        get: () => ({ conn: { driver, dialect, capabilities: () => ({ insert: true }), openCursor: (statement: { sql: string }) => ({
          fetch: async () => {
            if (statement.sql.startsWith('SELECT COUNT')) { countSqls.push(statement.sql); return { columns: [{ name: 'total_rows', type: 'BIGINT', kind: 'number' }], rows: [['1']], done: true }; }
            return { columns: [{ name: 'id', type: 'BIGINT', kind: 'number' }], rows: [['1']], done: true };
          }, close: vi.fn(async () => undefined), cancel: vi.fn(async () => 'requested'),
        }) } }),
        structure: async () => ({ ...structure, columns: [structure.columns[0]] }),
        errorFor: (_: unknown, error: Error) => ({ category: 'unknown', message: error.message }),
      } as unknown as SessionManager;
      expect((await exportTables(driverSessions, `count-${driver}`, 'p', [item], options)).status).toBe('ok');
      expect(countSqls).toEqual([`SELECT ${count} AS total_rows FROM ${dialect.qualify(object)}`]);
      const events = mocks.send.mock.calls.filter(([channel]) => channel === 'export:progress').map(([, payload]) => payload as { total?: number });
      expect(events[0]?.total).toBe(1);
    });
  }
});

describe('table file imports', () => {
  async function csv(contents: string) {
    const file = path.join(folder, 'input.csv'); await writeFile(file, contents);
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    return (await readTableImport(sessions, 'p', object, 'csv', { delimiter: ',', headers: true }))!;
  }
  it('previews rows without writing, then imports only mapped columns', async () => {
    const preview = await csv('id,name\n1,ไทย\n2,"comma,quote"');
    expect(preview.rows).toBe(2); expect(preview.sample[1]).toEqual(['2', 'comma,quote']); expect(insert).not.toHaveBeenCalled();
    const result = await importTable(sessions, preview.token, { id: 'id', name: 'name' }, false);
    expect(result).toMatchObject({ status: 'ok', rows: 2 });
    expect(mocks.send).toHaveBeenCalledWith('export:progress', { exportId: preview.token, rows: 2, total: 2, done: true });
    expect(insert.mock.calls[0][1].rows[0]).toEqual({ id: { kind: 'value', value: '1' }, name: { kind: 'value', value: 'ไทย' } });
    await expect(importTable(sessions, preview.token, { id: 'id' }, false)).rejects.toThrow();
  });
  it('validates all rows and duplicate mappings before writing any data', async () => {
    const preview = await csv('id,name\n1,ok\n,last');
    expect((await importTable(sessions, preview.token, { id: 'id', name: 'name' }, true)).status).toBe('error');
    expect(insert).not.toHaveBeenCalled();
    expect((await importTable(sessions, preview.token, { id: 'name', name: 'name' }, false)).status).toBe('error');
    expect(insert).not.toHaveBeenCalled(); releaseTableImport(preview.token);
  });
  it('reports confirmed rows when a later batch fails', async () => {
    const preview = await csv('id,name\n' + Array.from({ length: 120 }, (_, i) => `${i},row`).join('\n'));
    insert.mockResolvedValueOnce({ status: 'ok' }).mockResolvedValueOnce({ status: 'error', error: { category: 'permission', message: 'Denied' } });
    expect(await importTable(sessions, preview.token, { id: 'id', name: 'name' }, false)).toMatchObject({ status: 'error', rows: 100 });
  });
  it('imports JSON without rounding numeric values', async () => {
    const file = path.join(folder, 'input.json');
    await writeFile(file, '[{"id":9223372036854775807,"name":"ไทย"}]');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = (await readTableImport(sessions, 'p', object, 'json', { delimiter: ',', headers: true }))!;
    expect(preview.sample[0][0]).toBe('9223372036854775807');
    expect((await importTable(sessions, preview.token, { id: 'id', name: 'name' }, false)).status).toBe('ok');
    expect(insert.mock.calls[0][1].rows[0].id.value).toBe('9223372036854775807');
  });
  it.each([mysqlDialect, postgresDialect, mssqlDialect, databricksDialect])('previews and creates a new table for $driver only on import', async (dialect) => {
    const create = vi.fn(async () => ({ status: 'ok' }));
    const conn = { ...sessions.get('p').conn, driver: dialect.driver, dialect, capabilities: () => ({ insert: true, createTable: true }) };
    const targetSessions = { ...sessions, get: () => ({ conn }), create } as unknown as SessionManager;
    const file = path.join(folder, 'new_table.csv');
    await writeFile(file, 'id,name\n1,ไทย\n2,hello');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const target = dialect.driver === 'databricks' ? { catalog: 'main', schema: 'default', name: 't' } : object;
    const preview = (await readTableImport(targetSessions, 'p', target, 'csv', { delimiter: ',', headers: true, createNew: 'infer' }))!;
    expect(preview.newTable?.name).toBe('new_table');
    expect(preview.targetColumns[0].type).toBe('BIGINT');
    expect(create).not.toHaveBeenCalled(); expect(insert).not.toHaveBeenCalled();
    const outcome = await importTable(targetSessions, preview.token, { id: 'id', name: 'name' }, false);
    expect(outcome).toMatchObject({ status: 'ok', rows: 2, createdTable: { name: 'new_table' } });
    expect(create).toHaveBeenCalledOnce(); expect(insert).toHaveBeenCalledOnce();
  });
  it('continues a SQL import after a definite statement error when requested', async () => {
    const file = path.join(folder, 'ignore.sql');
    await writeFile(file, 'INSERT INTO t VALUES (1); INSERT INTO t VALUES (2); INSERT INTO t VALUES (3);');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = (await readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true }))!;
    fetchSql.mockResolvedValueOnce({ rowsAffected: 1 }).mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce({ rowsAffected: 1 });
    expect(await importTable(sessions, preview.token, {}, false, { ignoreSqlErrors: true })).toMatchObject({ status: 'error', rows: 2, statements: 3, failedStatements: 1, failures: [{ statement: 2 }] });
    expect(fetchSql).toHaveBeenCalledTimes(3);
  });
  it.each([mysqlDialect, postgresDialect, mssqlDialect, databricksDialect])('imports decimal commas and hex bytes on $driver', async (dialect) => {
    const binaryStructure = { ...structure, columns: [
      { ...structure.columns[0], name: 'amount', type: 'DECIMAL(20,4)', kind: 'number' },
      { ...structure.columns[1], name: 'bytes', type: 'BINARY', kind: 'binary' },
    ] };
    const targetSessions = { ...sessions, get: () => ({ conn: { ...sessions.get('p').conn, driver: dialect.driver, dialect } }), structure: async () => binaryStructure } as unknown as SessionManager;
    const file = path.join(folder, 'binary.csv');
    await writeFile(file, 'amount;bytes\n1234567890123456,0001;0x00FF');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = (await readTableImport(targetSessions, 'p', object, 'csv', { delimiter: ';', headers: true, decimal: ',' }))!;
    expect(await importTable(targetSessions, preview.token, { amount: 'amount', bytes: 'bytes' }, false)).toMatchObject({ status: 'ok', rows: 1 });
    expect(insert.mock.calls[0][1]).toMatchObject({ hexBinary: true, rows: [{ amount: { kind: 'value', value: '1234567890123456.0001' }, bytes: { kind: 'value', value: '00FF' } }] });
  });
  it('reviews SQL dumps before execution and reports a partially completed script', async () => {
    const file = path.join(folder, 'input.sql');
    await writeFile(file, 'INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = (await readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true }))!;
    expect(preview.statements).toBe(2); expect(fetchSql).not.toHaveBeenCalled();
    await writeFile(file, 'SELECT 999;');
    fetchSql.mockResolvedValueOnce({ rowsAffected: 1 }).mockRejectedValueOnce(new Error('Denied'));
    expect(await importTable(sessions, preview.token, {}, false)).toMatchObject({ status: 'error', rows: 1, statements: 1 });
    expect(fetchSql).toHaveBeenCalledWith('INSERT INTO t VALUES (1)'.length, { database: 'demo' });
    expect(closeCursor).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['multiple databases', 'DROP TABLE IF EXISTS `demand`.`t`; INSERT INTO other.t VALUES (1);', 'references multiple databases'],
    ['a qualified name in an unsupported position', 'INSERT INTO demand.t SELECT * FROM other.t;', 'outside a supported table reference'],
    ['database switch', 'USE demand; INSERT INTO t VALUES (1);', 'database switches'],
    ['executable comment', '/*!50000 USE demand */ INSERT INTO t VALUES (1);', 'executable comments'],
  ])('blocks a MySQL dump with %s before running any statements', async (_name, sql, reason) => {
    const file = path.join(folder, 'scope.sql.gz');
    await writeFile(file, gzipSync(`-- EarthQL export: demand.t\n${sql}`));
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true })).rejects.toThrow(reason);
    expect(closeCursor).not.toHaveBeenCalled();
    expect(fetchSql).not.toHaveBeenCalled();
  });
  it('imports a TablePlus MySQL dump with versioned session settings on one isolated connection', async () => {
    const file = path.join(folder, 'tableplus.sql');
    const dump = [
      '-- TablePlus 5.6.0', '-- Database: source',
      '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;',
      '/*!40101 SET NAMES utf8mb4 */;',
      '/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;',
      "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;",
      'CREATE TABLE child (id INT, parent_id INT REFERENCES parent (id));',
      'INSERT INTO child VALUES (1, 2);',
      'CREATE TABLE parent (id INT PRIMARY KEY);',
      'INSERT INTO parent VALUES (2);',
      '/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;',
      '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;',
      '/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;',
    ].join('\n');
    await writeFile(file, dump);
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const execute = vi.fn(async ({ sql }: { sql: string }) => sql.startsWith('INSERT') ? 1 : 0);
    const isolate = vi.fn(async (_database, run) => run(execute));
    const target = { ...sessions, get: () => ({ conn: { ...sessions.get('p').conn, withSqlDumpSession: isolate } }) } as unknown as SessionManager;
    const preview = (await readTableImport(target, 'p', object, 'sql', { delimiter: ',', headers: true }))!;
    expect(preview.statements).toBe(11);
    expect(preview.sqlPreview).toContain('FOREIGN_KEY_CHECKS=0');
    expect(isolate).not.toHaveBeenCalled();
    expect(await importTable(target, preview.token, {}, false)).toMatchObject({ status: 'ok', rows: 2, statements: 11 });
    expect(isolate).toHaveBeenCalledWith('demo', expect.any(Function));
    expect(execute).toHaveBeenCalledTimes(11);
    expect(closeCursor).not.toHaveBeenCalled();
  });
  it('rejects a standalone executable session command that switches databases', async () => {
    const file = path.join(folder, 'switch.sql');
    await writeFile(file, '/*!50000 USE demand */; INSERT INTO t VALUES (1);');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true })).rejects.toThrow('executable comments');
    expect(fetchSql).not.toHaveBeenCalled();
  });
  it('uses the selected database for old MySQL dumps and keeps the table names from the file', async () => {
    const file = path.join(folder, 'legacy.sql.gz');
    await writeFile(file, gzipSync("DROP TABLE IF EXISTS `demand`.`t`; CREATE TABLE `t` (id INT REFERENCES demand /* source */ . parent (id)); INSERT INTO `demand`.`t` VALUES (1, 'demand.t');"));
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const conn = sessions.get('p').conn;
    const openCursor = vi.fn(conn.openCursor);
    const recording = { ...sessions, get: () => ({ conn: { ...conn, openCursor } }) } as unknown as SessionManager;
    const preview = (await readTableImport(recording, 'p', { ...object, name: 'unrelated' }, 'sql', { delimiter: ',', headers: true }))!;
    expect(preview).toMatchObject({ mysqlSource: 'demand', statements: 3 });
    expect(preview.sqlPreview).toContain('DROP TABLE IF EXISTS `demo`.`t`');
    expect(openCursor).not.toHaveBeenCalled();
    fetchSql.mockResolvedValue({ rowsAffected: 1 });
    expect(await importTable(recording, preview.token, {}, false)).toMatchObject({ status: 'ok', statements: 3 });
    expect(openCursor.mock.calls).toEqual([
      [{ sql: 'DROP TABLE IF EXISTS `demo`.`t`' }, { database: 'demo' }],
      [{ sql: 'CREATE TABLE `t` (id INT REFERENCES `demo` /* source */ . parent (id))' }, { database: 'demo' }],
      [{ sql: "INSERT INTO `demo`.`t` VALUES (1, 'demand.t')" }, { database: 'demo' }],
    ]);
  });
  it('accepts local qualified identifiers, decimal values, and database names inside strings', async () => {
    const file = path.join(folder, 'local.sql');
    await writeFile(file, "DROP TABLE IF EXISTS `demo`.`t`; CREATE TABLE `t` (`id` DECIMAL(3,2) REFERENCES `demo`.`parent` (id)); INSERT INTO `demo`.`t` VALUES (1.25, 'demand.t; USE demand');");
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = await readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true });
    expect(preview?.statements).toBe(3);
    await releaseTableImport(preview!.token);
  });
  it('blocks a legacy dump ordered child first before executing its initial DROP', async () => {
    const file = path.join(folder, 'legacy-order.sql.gz');
    await writeFile(file, gzipSync([
      '-- EarthQL export: demand.t',
      'DROP TABLE IF EXISTS `demand`.`t`;',
      'CREATE TABLE `t` (id INT, FOREIGN KEY (id) REFERENCES `demand`.`parent` (id));',
      'INSERT INTO `demand`.`t` VALUES (1);',
      'DROP TABLE IF EXISTS `demand`.`parent`;',
      'CREATE TABLE `parent` (id INT PRIMARY KEY);',
      'INSERT INTO `demand`.`parent` VALUES (1);',
    ].join('\n')));
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true })).rejects.toThrow('its foreign key parent “parent” in the wrong order');
    expect(closeCursor).not.toHaveBeenCalled();
  });
  it('previews and streams SQL + GZIP that expands beyond 256 MiB', async () => {
    const file = path.join(folder, 'large.sql.gz');
    const line = `INSERT INTO t VALUES ('${'a'.repeat(1024 * 1024)}');\n`;
    const count = 257;
    function* rows() { for (let i = 0; i < count; i++) yield line; }
    await pipeline(Readable.from(rows()), createGzip(), createWriteStream(file));
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });

    const preview = (await readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true }))!;
    expect(preview.statements).toBe(count);
    expect(preview.sqlPreview).toBe(line.slice(0, 100000));
    expect(fetchSql).not.toHaveBeenCalled();
    fetchSql.mockResolvedValue({ rowsAffected: 1 });
    expect(await importTable(sessions, preview.token, {}, false)).toMatchObject({ status: 'ok', rows: count, statements: count });
    expect(mocks.send).toHaveBeenCalledWith('export:progress', { exportId: preview.token, rows: 0, statements: 0, totalStatements: count, done: false });
    expect(mocks.send).toHaveBeenCalledWith('export:progress', { exportId: preview.token, rows: count, statements: count, totalStatements: count, done: true });
    expect(fetchSql).toHaveBeenCalledTimes(count);
    expect(fetchSql).toHaveBeenLastCalledWith(line.length - 2, { database: 'demo' });
  }, 30_000);

  it('reports a corrupt GZIP file with a readable error before running SQL', async () => {
    const file = path.join(folder, 'broken.sql.gz');
    await writeFile(file, gzipSync('SELECT 1;').subarray(0, 10));
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true })).rejects.toThrow('The GZIP file is invalid or incomplete.');
    expect(fetchSql).not.toHaveBeenCalled();
  });
  it('stops a streaming import between statements and keeps the confirmed counts', async () => {
    const file = path.join(folder, 'stop.sql');
    await writeFile(file, 'INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    const preview = (await readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true }))!;
    fetchSql.mockImplementationOnce(async () => {
      cancelTableFileJob(preview.token);
      return { rowsAffected: 1 };
    });
    expect(await importTable(sessions, preview.token, {}, false)).toMatchObject({ status: 'cancelled', rows: 1, statements: 1 });
    expect(fetchSql).toHaveBeenCalledTimes(1);
    expect(closeCursor).toHaveBeenCalledTimes(1);
    await expect(importTable(sessions, preview.token, {}, false)).rejects.toThrow('expired');
  });
  it('rejects native client dump commands before running anything', async () => {
    const file = path.join(folder, 'native.sql');
    await writeFile(file, 'COPY t FROM stdin;\n1\n\\.');
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(readTableImport(sessions, 'p', object, 'sql', { delimiter: ',', headers: true })).rejects.toThrow();
    expect(fetchSql).not.toHaveBeenCalled();
  });

});
