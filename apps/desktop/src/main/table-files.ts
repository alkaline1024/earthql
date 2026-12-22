import { BrowserWindow, dialog } from 'electron';
import fs from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { finished, pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { cellToText, ctxForObject, describePath, makeError, runWrite, writeOutcome, isBinaryCell, kindFromTypeName, type CreateTableSpec, type ColumnInfo, type Cell, type DriverConnection, type DriverId, type InsertSpec, type ObjectPath, type QueryCursor, type ResultColumn, type TableStructure } from '@earthql/core';
import type { ExportResult, TableExportItem, TableExportOptions, TableImportExecutionOptions, TableImportFormat, TableImportOptions, TableImportPreview, TableImportResult } from '../shared/api';
import { TABLE_IMPORT_LIMIT_MIB } from '../shared/api';
import type { SessionManager } from './sessions';
import { csvRecord, decodeImport, insertStatementLine, importInsertStatement, importedBinaryHex, inferImportType, importTextType, jsonRecord, parseImport, safeFileName, structureSql, validateCsvSettings } from './table-file-formats';
import { readSqlDump } from './sql-dump-stream';
import { mysqlDumpSetting, scopeMysqlDumpStatement, type MysqlDumpScope } from './mysql-dump-scope';
import { orderMysqlRows } from './mysql-export-order';
import { recordMysqlDumpOrder, validateMysqlDumpOrder, type MysqlDumpOrder } from './mysql-dump-order';

const MIB = 1024 * 1024;
const jobs = new Map<string, { cancelled: boolean; cursor?: QueryCursor }>();
interface ImportPlan {
  profileId: string;
  object: ObjectPath;
  format: TableImportFormat;
  columns: string[];
  rows: (string | null)[][];
  newColumns?: ColumnInfo[];
  decimal?: '.' | ',';
  sql?: { file: string; directory: string; gzip: boolean; encoding?: string; driver: DriverId; statements: number; mysqlSource?: string; sessionSettings?: boolean; atomicTables?: string[] };
  cleanup?: ReturnType<typeof setTimeout>;
  expires: number;
  cancelled?: boolean;
}
const plans = new Map<string, ImportPlan>();
function windowForDialog() { return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]; }
function outputStream(file: string) {
  const stream = fs.createWriteStream(file, { flags: 'wx' });
  // Keep an error listener until finished() observes early filesystem errors.
  stream.on('error', () => undefined);
  return stream;
}
async function write(out: fs.WriteStream, text: string) {
  await new Promise<void>((resolve, reject) => out.write(text, (error) => error ? reject(error) : resolve()));
}
async function end(out: fs.WriteStream) { out.end(); await finished(out); }

/** Best-effort COUNT(*) of every exported table so progress can show rows/total. */
async function countExportRows(conn: DriverConnection, items: TableExportItem[], job: { cancelled: boolean; cursor?: QueryCursor }): Promise<number | undefined> {
  const count = conn.driver === 'mssql' ? 'COUNT_BIG(*)' : 'COUNT(*)';
  let total = 0;
  for (const item of items) {
    if (!item.data) continue;
    if (job.cancelled) return undefined;
    const cursor = conn.openCursor({ sql: `SELECT ${count} AS total_rows FROM ${conn.dialect.qualify(item.object)}` }, ctxForObject(item.object));
    job.cursor = cursor;
    try {
      const chunk = await cursor.fetch(1);
      const value = String(chunk.rows[0]?.[0] ?? '');
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return undefined;
      total += Number(value);
    } catch {
      // A failed count must never block the export; the progress bar just stays indeterminate.
      return undefined;
    } finally { await cursor.close().catch(() => undefined); job.cursor = undefined; }
  }
  return total;
}

export function cancelTableFileJob(id: string): void {
  const plan = plans.get(id);
  if (plan) plan.cancelled = true;
  const job = jobs.get(id);
  if (job) { job.cancelled = true; void job.cursor?.cancel().catch(() => undefined); }
}
export async function releaseTableImport(token: string): Promise<void> {
  const plan = plans.get(token);
  if (!plan || jobs.has(token)) return;
  plans.delete(token);
  clearTimeout(plan.cleanup);
  if (plan.sql) await rm(plan.sql.directory, { recursive: true, force: true }).catch(() => undefined);
}
export function tableImportTarget(token: string): { profileId: string; object: ObjectPath } {
  const plan = plans.get(token);
  if (!plan || plan.expires < Date.now()) throw makeError('config', 'This import preview expired. Choose the file again.');
  return { profileId: plan.profileId, object: plan.object };
}

function orderMysqlTables(items: TableExportItem[], structures: Map<TableExportItem, TableStructure>): TableExportItem[] {
  const key = (object: ObjectPath) => JSON.stringify([object.database, object.name]);
  const selected = new Map(items.map((item) => [key(item.object), item]));
  const pending = new Set<TableExportItem>();
  const ordered = new Set<TableExportItem>();
  function visit(item: TableExportItem): void {
    if (ordered.has(item)) return;
    if (pending.has(item)) throw makeError('unsupported', 'The selected tables have a circular foreign key dependency. Export them using a native database backup tool.');
    pending.add(item);
    const structure = structures.get(item)!;
    if (structure.constraintsStatus.state === 'denied' || structure.constraintsStatus.state === 'unsupported') {
      throw makeError('unsupported', `Cannot check foreign keys for ${describePath(item.object)}.`);
    }
    for (const constraint of structure.constraints) {
      if (!constraint.foreignTarget) continue;
      const parent = selected.get(key(constraint.foreignTarget.object));
      if (parent && parent !== item) visit(parent);
    }
    pending.delete(item);
    ordered.add(item);
  }
  items.forEach(visit);
  return [...ordered];
}

export async function exportTables(sessions: SessionManager, exportId: string, profileId: string, items: TableExportItem[], options: TableExportOptions): Promise<ExportResult> {
  if (jobs.has(exportId)) throw makeError('config', 'This export is already running.');
  if (!items.length || !['csv', 'json', 'sql', 'xlsx'].includes(options.format)) throw makeError('config', 'Select at least one table and a supported format.');
  if (options.format === 'csv') {
    validateCsvSettings(options.delimiter, options.quoteCharacter ?? '"');
    if (!['\n', '\r\n', '\r'].includes(options.lineBreak)) throw makeError('config', 'Invalid CSV line break.');
  }
  if (items.some((item) => item.columns && (!item.columns.length || new Set(item.columns).size !== item.columns.length))) throw makeError('config', 'Select at least one unique export column.');
  if (options.format === 'sql' && items.some((item) => item.drop && !item.structure)) throw makeError('config', 'DROP requires Structure to be selected for that table.');
  if (items.some((item) => !item.data && !(options.format === 'sql' && item.structure))) throw makeError('config', 'Select data or structure for each exported table.');
  const { conn } = sessions.get(profileId);
  const job: { cancelled: boolean; cursor?: QueryCursor } = { cancelled: false };
  jobs.set(exportId, job);
  const separate = options.format !== 'sql' && options.separateFiles === true;
  const zipped = !separate && items.length > 1 && (options.format === 'csv' || options.format === 'json');
  const ext = zipped ? 'zip' : options.format + (options.format === 'sql' && options.gzip ? '.gz' : '');
  const base = safeFileName(options.suggestedName.replace(/\.(csv|json|sql|xlsx|zip)(\.gz)?$/i, ''));
  let folder: string | undefined;
  let rows = 0;
  let total: number | undefined;
  const outputs: fs.WriteStream[] = [];
  const progress = (done = false) => windowForDialog()?.webContents.send('export:progress', { exportId, rows, total, done });
  try {
    const chosen = await dialog.showSaveDialog(windowForDialog(), { title: 'Export tables', defaultPath: path.join(os.homedir(), 'Downloads', separate ? base : `${base}.${ext}`), ...(separate ? {} : { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }) });
    if (chosen.canceled || !chosen.filePath) return { status: 'dialog-cancelled' };
    if (job.cancelled) return { status: 'cancelled-by-user', rows };
    const mysqlDump = conn.driver === 'mysql' && options.format === 'sql';
    const portableMysql = mysqlDump && items.every((item) => item.object.database === items[0].object.database);
    const dumpObject = (object: ObjectPath) => portableMysql ? { name: object.name } : object;
    const structures = new Map<TableExportItem, TableStructure>();
    if (mysqlDump && items.length > 1) {
      for (const item of items) {
        if (job.cancelled) return { status: 'cancelled-by-user', rows };
        structures.set(item, await sessions.structure(profileId, item.object));
      }
      items = orderMysqlTables(items, structures);
    }
    total = await countExportRows(conn, items, job);
    progress();
    folder = await mkdtemp(path.join(path.dirname(chosen.filePath), '.earthql-export-'));
    const destination = path.join(folder, 'output');
    if (separate) {
      // Publish the completed directory in one rename; never merge with existing exports.
      await mkdir(destination);
      const existing = await stat(chosen.filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (existing) throw makeError('config', 'Choose a new export folder name.');
    }
    const out = separate ? undefined : outputStream(destination);
    if (out) outputs.push(out);
    const archive = zipped ? archiver('zip', { zlib: { level: 6 } }) : null;
    let archiveFailure: Error | undefined;
    archive?.on('error', (error) => { archiveFailure = error; out?.destroy(error); });
    archive?.on('warning', (error) => { archiveFailure = error; out?.destroy(error); });
    if (archive && out) archive.pipe(out);
    const workbook = options.format === 'xlsx' && !separate ? new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out!, useStyles: false, useSharedStrings: false }) : null;
    const usedNames = new Set<string>();
    const uniqueName = (name: string, max = 140) => {
      const cleaned = safeFileName(name).replace(/[\[\]]/g, '_').replace(/^'+|'+$/g, '_').slice(0, max) || 'Table';
      let candidate = cleaned, n = 1;
      while (usedNames.has(candidate.toLowerCase())) { const suffix = `-${++n}`; candidate = cleaned.slice(0, max - suffix.length) + suffix; }
      usedNames.add(candidate.toLowerCase()); return candidate;
    };
    let mysqlZeroMode = false;
    // Remove children before parents, then restore parents before children.
    if (mysqlDump && !job.cancelled) {
      for (const item of [...items].reverse()) {
        if (item.drop) await write(out!, `DROP TABLE IF EXISTS ${conn.dialect.qualify(dumpObject(item.object))};\n`);
      }
    }
    for (const item of items) {
      if (job.cancelled) break;
      const structure = structures.get(item) ?? await sessions.structure(profileId, item.object);
      if (structure.kind === 'view' && options.format === 'sql' && (item.structure || item.drop)) throw makeError('unsupported', 'View structure exports are unavailable here. Export Data only.');
      let targetOut = out!;
      let targetFile: string | undefined;
      if (archive || separate) {
        targetFile = path.join(separate ? destination : folder, `${uniqueName(separate ? item.object.name : describePath(item.object))}.${options.format}`);
        targetOut = outputStream(targetFile); outputs.push(targetOut);
      }
      const tableWorkbook = separate && options.format === 'xlsx' ? new ExcelJS.stream.xlsx.WorkbookWriter({ stream: targetOut, useStyles: false, useSharedStrings: false }) : null;
      const worksheet = (tableWorkbook ?? workbook)?.addWorksheet(tableWorkbook ? safeFileName(item.object.name).replace(/[\[\]]/g, '_').replace(/^'+|'+$/g, '_').slice(0, 31) : uniqueName(item.object.name, 31));
      if (options.format === 'sql') {
        await write(targetOut, `-- EarthQL export: ${describePath(item.object).replace(/[\r\n]/g, ' ')}\n`);
        if (item.structure) {
          let ddl: string;
          if (conn.driver === 'mysql') {
            const cursor = conn.openCursor({ sql: `SHOW CREATE TABLE ${conn.dialect.qualify(item.object)}` }, ctxForObject(item.object)); job.cursor = cursor;
            try {
              const chunk = await cursor.fetch(1);
              const definition = cellToText(chunk.rows[0]?.[1] ?? '');
              const header = /^CREATE TABLE (?:`(?:``|[^`])+`\.)?`(?:``|[^`])+`(?=\s*\()/i;
              if (!header.test(definition)) throw makeError('unsupported', 'The database did not return a recognized table definition.');
              ddl = `${definition.replace(header, () => `CREATE TABLE ${conn.dialect.qualify(dumpObject(item.object))}`)};\n`;
            }
            finally { await cursor.close(); job.cursor = undefined; }
          } else ddl = structureSql(structure, conn.dialect);
          if (item.drop && !mysqlDump) await write(targetOut, `DROP TABLE IF EXISTS ${conn.dialect.qualify(item.object)};\n`);
          await write(targetOut, ddl);
        }
      }
      if (options.format === 'json') await write(targetOut, '[\n');
      let firstRow = true;
      let columns: ResultColumn[] | null = null;
      let sourceColumns: ResultColumn[] = [];
      let columnIndices: number[] = [];
      let tableRows = 0;
      if (item.data) {
        const selfReferences = mysqlDump ? structure.constraints.filter(({ foreignTarget }) =>
          foreignTarget?.object.database === item.object.database && foreignTarget?.object.name === item.object.name,
        ) : [];
        if (mysqlDump && structure.kind === 'table' && ['denied', 'unsupported'].includes(structure.constraintsStatus.state)) {
          throw makeError('unsupported', `Cannot check foreign keys for ${describePath(item.object)}.`);
        }
        const pendingRows: Cell[][] | undefined = selfReferences.length ? [] : undefined;
        const query = conn.dialect.buildBrowseAll({ object: item.object, filters: [] }, structure.columnsStatus.state === 'ok' ? structure.columns : undefined);
        if (query.errors.length) throw makeError('config', query.errors.join('\n'));
        const cursor = conn.openCursor({ sql: query.sql, params: query.params }, ctxForObject(item.object)); job.cursor = cursor;
        try {
          for (;;) {
            if (job.cancelled) break;
            const chunk = await cursor.fetch(1000);
            if (!columns) {
              sourceColumns = chunk.columns ?? [];
              columnIndices = item.columns ? item.columns.map((name) => sourceColumns.findIndex((column) => column.name === name)) : sourceColumns.map((_, index) => index);
              if (columnIndices.some((index) => index < 0)) throw makeError('config', 'An export column no longer exists. Refresh the table and try again.');
              columns = columnIndices.map((index) => sourceColumns[index]);
              if (new Set(columns.map((column) => column.name)).size !== columns.length) throw makeError('unsupported', 'Duplicate result column names cannot be exported without losing data.');
              if (options.format === 'sql' && conn.driver === 'mssql' && structure.columns.some((column) => column.isIdentity)) await write(targetOut, `SET IDENTITY_INSERT ${conn.dialect.qualify(item.object)} ON;\n`);
              if (options.format === 'csv') {
                if (options.bom) await write(targetOut, '\uFEFF');
                if (options.headers) await write(targetOut, csvRecord(columns.map((column) => column.name), options));
              }
              if (worksheet && options.headers) worksheet.addRow(columns.map((column) => column.name)).commit();
            }
            const metadata = columns.map((column) => structure.columns.find((info) => info.name === column.name));
            const numeric = metadata.map((column) => column?.kind === 'number');
            for (const sourceRow of chunk.rows) {
              const row = columnIndices.map((index) => sourceRow[index]);
              if (job.cancelled) break;
              if (row.some((cell) => isBinaryCell(cell) && cell.truncated)) throw makeError('unsupported', 'This driver returned truncated binary data. Use a native database dump for a lossless export.');
              if (options.format === 'csv') await write(targetOut, csvRecord(row, options, numeric));
              if (options.format === 'json') { await write(targetOut, `${firstRow ? '' : ',\n'}  ${jsonRecord(columns, row)}`); firstRow = false; }
              if (options.format === 'sql') {
                if (mysqlDump && !mysqlZeroMode && metadata.some((column, index) => column?.isIdentity && cellToText(row[index]) === '0')) {
                  await write(targetOut, "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n");
                  mysqlZeroMode = true;
                }
                if (pendingRows) pendingRows.push(sourceRow);
                else await write(targetOut, `${insertStatementLine(dumpObject(item.object), columns, row, metadata, conn.dialect)}\n`);
              }
              if (worksheet) {
                if (tableRows + (options.headers ? 1 : 0) >= 1048576) throw makeError('unsupported', 'Excel supports at most 1,048,576 rows per sheet. Export CSV or JSON instead.');
                worksheet.addRow(row.map((cell) => isBinaryCell(cell) ? (cell.$binary ? "X'" + cell.$binary + "'" : '') : cell)).commit();
              }
              tableRows++; rows++;
            }
            progress();
            if (chunk.done) break;
          }
        } finally { await cursor.close().catch(() => undefined); job.cursor = undefined; }
        if (pendingRows && columns && !job.cancelled) {
          const metadata = columns.map((column) => structure.columns.find((info) => info.name === column.name));
          for (const row of orderMysqlRows(pendingRows, sourceColumns, selfReferences)) {
            if (job.cancelled) break;
            await write(targetOut, `${insertStatementLine(dumpObject(item.object), columns, columnIndices.map((index) => row[index]), metadata, conn.dialect)}\n`);
          }
        }
      }
      if (options.format === 'sql' && item.data && conn.driver === 'mssql' && structure.columns.some((column) => column.isIdentity)) await write(targetOut, `SET IDENTITY_INSERT ${conn.dialect.qualify(item.object)} OFF;\n`);
      if (options.format === 'json') await write(targetOut, '\n]\n');
      worksheet?.commit();
      if (tableWorkbook) { await tableWorkbook.commit(); await finished(targetOut); }
      else if (targetFile) { await end(targetOut); archive?.file(targetFile, { name: path.basename(targetFile) }); }
    }
    if (mysqlZeroMode && !job.cancelled) await write(out!, '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n');
    if (job.cancelled) { out?.destroy(); return { status: 'cancelled-by-user', rows }; }
    if (archive) { await archive.finalize(); await finished(out!); if (archiveFailure) throw archiveFailure; }
    else if (workbook) { await workbook.commit(); await finished(out!); }
    else if (out) await end(out);
    let readyFile = destination;
    if (options.format === 'sql' && options.gzip) {
      readyFile = path.join(folder, 'compressed');
      const compressed = outputStream(readyFile); outputs.push(compressed);
      await pipeline(fs.createReadStream(destination), createGzip(), compressed);
    }
    if (job.cancelled) return { status: 'cancelled-by-user', rows };
    await rename(readyFile, chosen.filePath);
    progress(true);
    return { status: 'ok', rows, path: chosen.filePath };
  } catch (error) {
    return job.cancelled ? { status: 'cancelled-by-user', rows } : { status: 'error', rows, error: sessions.errorFor(profileId, error) };
  } finally {
    jobs.delete(exportId);
    for (const stream of outputs) stream.destroy();
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function readTableImport(sessions: SessionManager, profileId: string, object: ObjectPath, format: TableImportFormat, options: TableImportOptions): Promise<TableImportPreview | null> {
  for (const [token, plan] of plans) if (plan.expires < Date.now()) await releaseTableImport(token);
  if (plans.size >= 12) throw makeError('config', 'Close another import window before opening a new file.');
  if (!['csv', 'json', 'sql'].includes(format)) throw makeError('config', 'Unsupported import format.');
  const { conn } = sessions.get(profileId);
  const createNew = format !== 'sql' && (!!options.createNew || !object.name);
  if (createNew && !conn.capabilities().createTable) throw makeError('unsupported', 'This connection does not support creating tables.');
  const structure = !createNew && format !== 'sql' ? await sessions.structure(profileId, object, true) : undefined;
  if (structure && structure.kind !== 'table') throw makeError('unsupported', 'Import into a base table instead of a view.');
  const chosen = await dialog.showOpenDialog(windowForDialog(), { title: `Import ${format.toUpperCase()}`, properties: ['openFile'], filters: [{ name: format.toUpperCase(), extensions: format === 'sql' ? ['sql', 'gz'] : [format] }] });
  if (chosen.canceled || !chosen.filePaths[0]) return null;
  const source = chosen.filePaths[0];
  const info = await stat(source);
  if (!info.isFile()) throw makeError('config', 'Choose a regular file to import.');
  const token = randomUUID();
  const fileName = path.basename(source);
  const targetColumns = (structure?.columns ?? []).map((column) => ({ name: column.name, type: column.type, nullable: column.nullable, generated: !!column.isGenerated || (!!column.isIdentity && !['mysql', 'postgres', 'mssql'].includes(conn.driver)) }));
  if (format === 'sql') {
    if (conn.driver === 'mysql' && !object.database) throw makeError('config', 'Select a MySQL database before importing a SQL dump.');
    // Keep a private snapshot so Import executes exactly what Preview validated.
    const directory = await mkdtemp(path.join(os.tmpdir(), 'earthql-sql-import-'));
    const file = path.join(directory, 'dump');
    const gzip = /\.gz$/i.test(fileName);
    let sqlPreview = '';
    let statements = 0;
    const mysqlScope: MysqlDumpScope = {};
    const mysqlTables = new Map<string, MysqlDumpOrder>();
    let unknownTable = false;
    const mysqlDatabase = conn.driver === 'mysql' ? object.database : undefined;
    const appendPreview = (text: string) => { sqlPreview += text.slice(0, 100000 - sqlPreview.length); };
    try {
      await copyFile(source, file, fs.constants.COPYFILE_FICLONE);
      for await (const sql of readSqlDump(file, gzip, conn.driver, mysqlDatabase ? undefined : appendPreview, options.encoding)) {
        statements++;
        if (mysqlDatabase) {
          const parents = new Set<string>();
          const scoped = scopeMysqlDumpStatement(sql, mysqlDatabase, mysqlScope, statements, parents);
          if (!mysqlDumpSetting(scoped) && !recordMysqlDumpOrder(mysqlTables, scoped, statements, parents)) unknownTable = true;
          if (sqlPreview.length < 100000) { appendPreview(scoped); appendPreview(';\n'); }
        }
      }
      if (!statements) throw makeError('config', 'The file contains no SQL statements.');
      if (!mysqlScope.disabledForeignKeysBeforeTables) validateMysqlDumpOrder(mysqlTables);
      if (mysqlScope.hasSessionSettings && !conn.withSqlDumpSession) throw makeError('unsupported', 'This connection cannot run SQL dump session settings.');
      const atomic = !!(mysqlDatabase && conn.withInnoDbTransaction && !mysqlScope.hasDdl && !mysqlScope.hasSessionSettings);
      if (atomic && unknownTable) throw makeError('unsupported', 'The target table of an INSERT could not be verified for a transactional import.');
      const atomicTables = atomic ? [...mysqlTables.keys()] : undefined;
      const ttl = 30 * 60 * 1000;
      const cleanup = setTimeout(() => { void releaseTableImport(token); }, ttl).unref();
      plans.set(token, { profileId, object, format, columns: [], rows: [], sql: { file, directory, gzip, encoding: options.encoding, driver: conn.driver, statements, mysqlSource: mysqlScope.source, sessionSettings: mysqlScope.hasSessionSettings, atomicTables }, expires: Date.now() + ttl, cleanup });
      return { token, fileName, columns: [], sample: [], rows: 0, statements, sqlPreview, targetColumns, atomic, mysqlSource: mysqlScope.source, sqlDestination: { profileId, ...ctxForObject(object) } };
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }
  const limit = TABLE_IMPORT_LIMIT_MIB[format];
  const maxBytes = limit * MIB;
  if (info.size > maxBytes) throw makeError('config', `Choose a file up to ${limit} MiB.`);
  const bytes = await readFile(source);
  if (bytes.length > maxBytes) throw makeError('config', `Choose a file up to ${limit} MiB.`);
  const parsed = parseImport(decodeImport(bytes, options.encoding), format, options);
  if (parsed.rows.length > 200000) throw makeError('config', 'Import at most 200,000 rows per file. Split this file into smaller parts.');
  if (!parsed.rows.length) throw makeError('config', 'The file contains no data rows.');
  let newColumns: ColumnInfo[] | undefined;
  if (createNew) {
    object = { ...object, name: path.parse(fileName).name };
    newColumns = parsed.columns.map((name, ordinal) => {
      const values = parsed.rows.map((row) => row[ordinal]);
      const type = options.createNew === 'text' ? importTextType(conn.driver) : inferImportType(values.map((value) => options.decimal === ',' && value !== null && /^-?\d+,\d+$/.test(value) ? value.replace(',', '.') : value), conn.driver);
      return { ordinal, name, type, kind: kindFromTypeName(type), nullable: true, isPrimaryKey: false, defaultValue: null };
    });
    targetColumns.push(...newColumns.map((column) => ({ name: column.name, type: column.type, nullable: true, generated: false })));
  }
  plans.set(token, { profileId, object, format, ...parsed, newColumns, decimal: options.decimal, expires: Date.now() + 30 * 60 * 1000 });
  return { token, fileName, newTable: createNew ? object : undefined, atomic: !!conn.withInnoDbTransaction, columns: parsed.columns, sample: parsed.rows.slice(0, 100), rows: parsed.rows.length, targetColumns };
}

export async function importTable(sessions: SessionManager, token: string, mapping: Record<string, string>, emptyAsNull: boolean, options: TableImportExecutionOptions = {}): Promise<TableImportResult> {
  const plan = plans.get(token);
  if (!plan || plan.expires < Date.now()) throw makeError('config', 'This import preview expired. Choose the file again.');
  if (jobs.has(token)) throw makeError('config', 'This import is already running.');
  if (plan.cancelled) { await releaseTableImport(token); return { status: 'cancelled', rows: 0 }; }
  const job: { cancelled: boolean; cursor?: QueryCursor } = { cancelled: false };
  jobs.set(token, job);
  let rows = 0;
  let statements = 0;
  let failedStatements = 0;
  const failures: NonNullable<TableImportResult['failures']> = [];
  let started = false;
  let createdTable: ObjectPath | undefined;
  let atomic = false;
  function checkCancelled() {
    if (job.cancelled) throw makeError('cancelled', 'Import cancelled.');
  }
  try {
    const { conn } = sessions.get(plan.profileId);
    if (plan.sql !== undefined) {
      if (conn.driver !== plan.sql.driver) throw makeError('config', 'The target driver changed. Choose the SQL file again.');
      started = true;
      const context = ctxForObject(plan.object);
      const mysqlScope: MysqlDumpScope = { source: plan.sql.mysqlSource };
      const totalStatements = plan.sql.statements;
      const progress = (done = false) => windowForDialog()?.webContents.send('export:progress', {
        exportId: token, rows, statements, totalStatements, done,
      });
      progress();
      let lastProgress = Date.now();
      if (plan.sql.atomicTables && !options.ignoreSqlErrors) {
        atomic = true;
        if (!conn.withInnoDbTransaction) throw makeError('unsupported', 'Transactional imports are unavailable on this connection.');
        const { file, gzip, atomicTables } = plan.sql;
        await conn.withInnoDbTransaction(context.database!, atomicTables, async (execute) => {
          for await (const statement of readSqlDump(file, gzip, conn.driver, undefined, plan.sql?.encoding)) {
            checkCancelled();
            const sql = scopeMysqlDumpStatement(statement, context.database!, mysqlScope, statements + 1);
            rows += await execute({ sql });
            statements++;
            if (Date.now() - lastProgress >= 150) {
              lastProgress = Date.now();
              progress();
            }
          }
          checkCancelled();
        });
        progress(true);
        return { status: 'ok', rows, statements };
      }
      const sqlPlan = plan.sql;
      const executeDump = async (execute?: (statement: { sql: string }) => Promise<number>): Promise<TableImportResult> => {
        for await (const statement of readSqlDump(sqlPlan.file, sqlPlan.gzip, conn.driver, undefined, sqlPlan.encoding)) {
          if (job.cancelled) return { status: 'cancelled', rows, statements };
          const sql = conn.driver === 'mysql' ? scopeMysqlDumpStatement(statement, context.database!, mysqlScope, statements + 1) : statement;
          try {
            if (execute) rows += await execute({ sql });
            else {
              job.cursor = conn.openCursor({ sql }, context);
              const chunk = await job.cursor.fetch(100);
              rows += chunk.rowsAffected ?? 0;
            }
            statements++;
          } catch (cause) {
            const error = writeOutcome(conn.classifyError(cause), sql, conn);
            const status = error.category === 'cancelled' || error.category === 'outcome_unknown' ? error.category : 'error';
            if (!options.ignoreSqlErrors || ['cancelled', 'outcome_unknown', 'network', 'timeout'].includes(error.category)) {
              return { status, error, rows, statements, failedStatements, failures };
            }
            failedStatements++;
            statements++;
            if (failures.length < 10) failures.push({ statement: statements, error });
          } finally {
            await job.cursor?.close().catch(() => undefined);
            job.cursor = undefined;
          }
          if (Date.now() - lastProgress >= 150) {
            lastProgress = Date.now();
            progress();
          }
        }
        progress(true);
        if (failedStatements) return { status: 'error', rows, statements, failedStatements, failures, error: makeError('unknown', 'Import completed with ' + failedStatements + ' failed statements.') };
        return { status: 'ok', rows, statements };
      };
      if (sqlPlan.sessionSettings) {
        if (!conn.withSqlDumpSession) throw makeError('unsupported', 'This connection cannot run SQL dump session settings.');
        return await conn.withSqlDumpSession(context.database!, executeDump);
      }
      return await executeDump();

    }
    if (!conn.capabilities().insert) throw makeError('unsupported', 'This connection does not support importing rows.');
    const targetObject = plan.newColumns && options.newTableName !== undefined
      ? { ...plan.object, name: options.newTableName.trim() } : plan.object;
    if (!targetObject.name) throw makeError('config', 'Enter a new table name.');
    const newColumns = plan.newColumns?.map((column) => {
      const type = options.createColumnTypes && Object.hasOwn(options.createColumnTypes, column.name) ? options.createColumnTypes[column.name] : column.type;
      return { ...column, type, kind: kindFromTypeName(type) };
    });
    const structure: TableStructure = newColumns ? { object: targetObject, kind: 'table', columns: newColumns, columnsStatus: { state: 'ok' }, indexes: [], indexesStatus: { state: 'empty' }, constraints: [], constraintsStatus: { state: 'empty' } } : await sessions.structure(plan.profileId, targetObject, true);
    const chosen = plan.columns.map((source, index) => ({ index, name: mapping[source], info: structure.columns.find((column) => column.name === mapping[source]) })).filter((column) => column.name);
    if (!chosen.length || chosen.some((column) => !column.info || column.info.isGenerated || (column.info.isIdentity && !['mysql', 'postgres', 'mssql'].includes(conn.driver))) || new Set(chosen.map((column) => column.name)).size !== chosen.length) throw makeError('config', 'Map at least one source field to a unique, writable target column.');
    const mode = newColumns ? 'stop' : options.insertMode ?? 'stop';
    if (!['stop', 'update', 'replace'].includes(mode)) throw makeError('config', 'Choose a valid insert option.');
    const usesIdentity = chosen.some(({ info }) => info?.isIdentity);
    const preserveAutoIncrementZero = conn.driver === 'mysql' && chosen.some(({ info, index }) => info?.isIdentity && plan.rows.some((row) => /^0+$/.test(row[index] ?? '')));
    const batchSize = mode === 'update' && conn.driver === 'postgres' ? 1 : Math.max(1, Math.min(100, Math.floor(2000 / chosen.length), conn.dialect.maxInsertRows));
    const specFor = (offset: number): InsertSpec => ({
      object: targetObject,
      hexBinary: chosen.some(({ info }) => info?.kind === 'binary'),
      columns: chosen.map(({ info }) => ({ name: info!.name, type: info!.type, kind: info!.kind })),
      rows: plan.rows.slice(offset, offset + batchSize).map((row, rowIndex) => Object.fromEntries(chosen.map(({ index, name, info }) => {
        let value = row[index];
        if (value === null || (emptyAsNull && value === '')) {
          if (info?.nullable === false) throw makeError('config', 'Row ' + (offset + rowIndex + 1) + ': ' + name + ' does not allow NULL.');
          return [name, { kind: 'null' }];
        }
        if (info?.kind === 'binary') value = importedBinaryHex(value);
        if (info?.kind === 'number' && plan.decimal === ',' && /^-?\d+,\d+(?:[eE][+-]?\d+)?$/.test(value)) value = value.replace(',', '.');
        return [name, { kind: 'value', value }];
      }))),
    });
    const statementFor = (offset: number) => importInsertStatement(specFor(offset), structure, conn.dialect, mode);
    // Validate every batch before writing any rows.
    for (let offset = 0; offset < plan.rows.length; offset += batchSize) {
      const statement = statementFor(offset);
      if (statement.errors.length) throw makeError('config', statement.errors.join('\n'));
    }
    if (newColumns) {
      const create: CreateTableSpec = { object: targetObject, ifNotExists: false, columns: chosen.map(({ info }) => ({ name: info!.name, type: info!.type, nullable: true, primaryKey: false, default: { kind: 'none' } })) };
      const ddl = conn.dialect.buildCreateTable(create);
      if (ddl.errors.length) throw makeError('config', ddl.errors.join('\n'));
      checkCancelled();
      started = true;
      const result = await sessions.create(plan.profileId, create);
      if (result.status !== 'ok') return { status: result.status, rows, error: result.error };
      createdTable = targetObject;
    }
    if (conn.withInnoDbTransaction) {
      atomic = started = true;
      await conn.withInnoDbTransaction(targetObject.database ?? conn.defaultContext().database ?? '', [targetObject.name], async (execute) => {
        for (let offset = 0; offset < plan.rows.length; offset += batchSize) {
          checkCancelled();
          await execute(statementFor(offset));
          rows += specFor(offset).rows.length;
          windowForDialog()?.webContents.send('export:progress', { exportId: token, rows, total: plan.rows.length, done: false });
        }
        checkCancelled();
      }, { preserveAutoIncrementZero });
      windowForDialog()?.webContents.send('export:progress', { exportId: token, rows, total: plan.rows.length, done: true });
      return { status: 'ok', rows, ...(createdTable ? { createdTable } : {}) };
    }
    for (let offset = 0; offset < plan.rows.length; offset += batchSize) {
      if (job.cancelled) return { status: 'cancelled', rows, ...(createdTable ? { createdTable } : {}) };
      started = true;
      const spec = specFor(offset);
      const result = mode === 'stop' && !usesIdentity ? await sessions.insert(plan.profileId, spec) : await runWrite(conn, statementFor(offset), ctxForObject(targetObject));
      if (result.status !== 'ok') return { status: result.status, rows, error: result.error, ...(createdTable ? { createdTable } : {}) };
      rows += spec.rows.length;
      windowForDialog()?.webContents.send('export:progress', { exportId: token, rows, total: plan.rows.length, done: rows === plan.rows.length });
    }
    return { status: 'ok', rows, ...(createdTable ? { createdTable } : {}) };
  } catch (error) {
    const info = sessions.errorFor(plan.profileId, error);
    const status = info.category === 'cancelled' || info.category === 'outcome_unknown' ? info.category : 'error';
    return { status, rows: atomic ? 0 : rows, ...(createdTable ? { createdTable } : {}), statements: plan.sql ? (atomic ? 0 : statements) : undefined, error: info };

  } finally {
    jobs.delete(token);
    if (started) await releaseTableImport(token);
  }
}
