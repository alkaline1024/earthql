import { cellToText, isBinaryCell, makeError, type DriverId, type BuiltStatement, type InsertSpec, type Cell, type ColumnInfo, type Dialect, type ObjectPath, type ResultColumn, type TableStructure } from '@earthql/core';
import { TextDecoder } from 'node:util';
import { parse as parseCsv } from 'csv-parse/sync';
import { parse as parseJson, isLosslessNumber, LosslessNumber, stringify as stringifyJson } from 'lossless-json';
import type { TableExportOptions, TableImportFormat, TableImportOptions, TableImportInsertMode } from '../shared/api';

export function safeFileName(value: string): string {
  return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+|[. ]+$/g, '').trim().slice(0, 160) || 'export';
}

/** Delimiter and quote must be distinct single characters; neither may be a line break. */
export function validateCsvSettings(delimiter: string, quote: string) {
  if ([...delimiter].length !== 1 || [...quote].length !== 1 || delimiter === quote || /[\r\n\0]/.test(delimiter + quote)) {
    throw makeError('config', 'Choose distinct, single-character CSV delimiter and quote values.');
  }
}

export function csvRecord(values: Cell[], options: TableExportOptions, numeric?: boolean[]): string {
  const quote = options.quoteCharacter ?? '"';
  return values.map((value, index) => {
    if (value === null) return options.nullToEmpty ? '' : 'NULL';
    let text = isBinaryCell(value) ? (value.$binary ? "X'" + value.$binary + "'" : '') : cellToText(value);
    if (options.replaceLineBreaks) text = text.replace(/\r\n|\r|\n/g, ' ');
    if (options.decimal === ',' && numeric?.[index]) text = text.replace('.', ',');
    return options.quote === 'all' || isBinaryCell(value) || text === '' || text === 'NULL' || text.includes(options.delimiter) || text.includes(quote) || /[\r\n]|^\s|\s$/.test(text)
      ? quote + text.replaceAll(quote, quote + quote) + quote : text;
  }).join(options.delimiter) + options.lineBreak;
}

export function importDecoder(encoding = 'utf-8'): TextDecoder {
  try { return new TextDecoder(encoding, { fatal: true }); }
  catch { throw makeError('config', 'Choose a supported file encoding.'); }
}

export function decodeImport(bytes: Uint8Array, encoding?: string): string {
  const decoder = importDecoder(encoding);
  try { return decoder.decode(bytes); }
  catch { throw makeError('config', 'The file could not be decoded with the selected encoding.'); }
}

export function jsonRecord(columns: ResultColumn[], row: Cell[]): string {
  const record = Object.create(null);
  columns.forEach((column, index) => {
    const value = row[index] ?? null;
    if (isBinaryCell(value)) record[column.name] = value.$binary ? "X'" + value.$binary + "'" : '';
    else if (column.kind === 'number' && typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
      record[column.name] = new LosslessNumber(value);
    } else record[column.name] = value;
  });
  return stringifyJson(record) ?? '{}';
}

/** Accept legacy EarthQL binary JSON objects and the hex strings exported by TablePlus. */
export function importedBinaryHex(value: string): string {
  if (/^X'(?:[0-9a-f]{2})*'$/i.test(value)) return value.slice(2, -1);
  if (/^(0x|\\x)[0-9a-f]*$/i.test(value) && value.length % 2 === 0) return value.slice(2);
  if (value.startsWith('{')) {
    try {
      const binary = JSON.parse(value);
      if (isBinaryCell(binary) && !binary.truncated && /^(?:[0-9a-f]{2})*$/i.test(binary.$binary)) return binary.$binary;
    } catch { /* A non-hex JSON value is rejected below. */ }
  }
  if (/^(?:[0-9a-f]{2})*$/i.test(value)) return value;
  throw makeError('config', 'Binary imports require a hexadecimal value such as 0xABCD.');
}

export function sqlValue(value: Cell, column: ColumnInfo | undefined, dialect: Dialect): string {
  if (value === null) return 'NULL';
  if (isBinaryCell(value)) {
    if (value.truncated) throw makeError('unsupported', 'Binary values are truncated by this driver. A lossless SQL export is unavailable.');
    if (dialect.driver === 'postgres') return `decode('${value.$binary}', 'hex')`;
    if (dialect.driver === 'mysql') return "X'" + value.$binary + "'";
    if (dialect.driver === 'databricks') return `unhex('${value.$binary}')`;
    return `0x${value.$binary}`;
  }
  return dialect.literalForType(cellToText(value), column?.type ?? 'TEXT');
}

/** One `INSERT INTO ... VALUES (...);` line for a single row, writable columns only. */
export function insertStatementLine(object: ObjectPath, columns: ResultColumn[], row: Cell[], metadata: (ColumnInfo | undefined)[], dialect: Dialect): string {
  const included = columns.map((column, index) => ({ column, index })).filter(({ index }) => !metadata[index]?.isGenerated || !!metadata[index]?.isIdentity);
  if (!included.length) throw makeError('unsupported', 'No writable columns are available for an INSERT statement.');
  const overriding = dialect.driver === 'postgres' && metadata.some((column) => column?.isIdentity) ? ' OVERRIDING SYSTEM VALUE' : '';
  return `INSERT INTO ${dialect.qualify(object)} (${included.map(({ column }) => dialect.quoteIdent(column.name)).join(', ')})${overriding} VALUES (${included.map(({ index }) => sqlValue(row[index], metadata[index], dialect)).join(', ')});`;
}

/** Multiple rows as one newline-separated block of INSERT statements, for copying to the clipboard. */
export function insertStatementText(object: ObjectPath, columns: ResultColumn[], rows: Cell[][], metadata: (ColumnInfo | undefined)[], dialect: Dialect): string {
  return rows.map((row) => insertStatementLine(object, columns, row, metadata, dialect)).join('\n');
}

export function importTextType(driver: DriverId): string {
  return driver === 'mssql' ? 'NVARCHAR(MAX)' : driver === 'databricks' ? 'STRING' : driver === 'mysql' ? 'LONGTEXT' : 'TEXT';
}

/** Infer only values that can be represented without changing precision or stripping leading zeroes. */
export function inferImportType(values: (string | null)[], driver: DriverId): string {
  const present = values.filter((value): value is string => value !== null);
  if (!present.length) return importTextType(driver);
  if (present.every((value) => /^-?(0|[1-9]\d*)$/.test(value))) {
    const min = -9223372036854775808n, max = 9223372036854775807n;
    if (present.every((value) => { const number = BigInt(value); return number >= min && number <= max; })) return 'BIGINT';
  }
  if (present.every((value) => /^(true|false)$/i.test(value))) return driver === 'mssql' ? 'BIT' : 'BOOLEAN';
  if (present.every((value) => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value))) {
    let scale = 0, whole = 1;
    for (const value of present) {
      const [integer, decimal = ''] = value.replace(/^-/, '').split('.');
      whole = Math.max(whole, integer.length);
      scale = Math.max(scale, decimal.length);
    }
    if (whole + scale <= 38 && (driver !== 'mysql' || scale <= 30)) return 'DECIMAL(' + (whole + scale) + ',' + scale + ')';
  }
  return importTextType(driver);
}

/** Generate conflict handling using the target driver's native INSERT syntax. */
export function importInsertStatement(spec: InsertSpec, structure: TableStructure, dialect: Dialect, mode: TableImportInsertMode): BuiltStatement {
  const statement = dialect.buildInsert(spec);
  const includesIdentity = structure.columns.some((column) => column.isIdentity && spec.columns.some(({ name }) => name === column.name));
  if (includesIdentity && dialect.driver === 'postgres') {
    const values = statement.sql.lastIndexOf('\nVALUES\n');
    statement.sql = statement.sql.slice(0, values) + ' OVERRIDING SYSTEM VALUE' + statement.sql.slice(values);
  }
  if (includesIdentity && dialect.driver === 'mssql') {
    const table = dialect.qualify(spec.object);
    statement.sql = [
      'SET IDENTITY_INSERT ' + table + ' ON;',
      'BEGIN TRY', statement.sql + ';',
      'SET IDENTITY_INSERT ' + table + ' OFF;',
      'END TRY BEGIN CATCH',
      'SET IDENTITY_INSERT ' + table + ' OFF;', 'THROW;', 'END CATCH;',
    ].join('\n');
  }
  if (mode === 'stop') return statement;
  if (dialect.driver === 'mysql') {
    if (mode === 'replace') return { ...statement, sql: statement.sql.replace(/^INSERT INTO /, 'REPLACE INTO ') };
    const assignments = spec.columns.map(({ name }) => {
      const column = dialect.quoteIdent(name);
      return column + ' = VALUES(' + column + ')';
    });
    return { ...statement, sql: statement.sql + ' ON DUPLICATE KEY UPDATE ' + assignments.join(', ') };
  }
  if (dialect.driver === 'postgres' && mode === 'update') {
    const primary = structure.columns.filter((column) => column.isPrimaryKey).map((column) => column.name);
    const names = spec.columns.map((column) => column.name);
    const unique = structure.constraints.filter((constraint) => constraint.type === 'UNIQUE').map((constraint) => constraint.columns);
    const key = [primary, ...unique].find((columns) => columns.length && columns.every((column) => names.includes(column)));
    if (!key) throw makeError('config', 'Update on duplicate requires all columns of a primary or unique key to be mapped.');
    const keys = key.map((name) => dialect.quoteIdent(name));
    const assignments = names.filter((name) => !key.includes(name)).map((name) => {
      const column = dialect.quoteIdent(name);
      return column + ' = EXCLUDED.' + column;
    });
    const action = assignments.length ? 'DO UPDATE SET ' + assignments.join(', ') : 'DO NOTHING';
    return { ...statement, sql: statement.sql + ' ON CONFLICT (' + keys.join(', ') + ') ' + action };
  }
  throw makeError('unsupported', 'This insert option is unavailable for the target driver.');
}

/** Metadata-based DDL; preserve known constraints and defaults rather than silently omitting them. */
export function structureSql(structure: TableStructure, dialect: Dialect): string {
  if (structure.columnsStatus.state !== 'ok') throw makeError('unsupported', 'Column metadata is required to export structure.');
  if (structure.columns.some((column) => column.isGenerated || column.isIdentity || /\bnextval\s*\(/i.test(column.defaultValue ?? ''))) {
    throw makeError('unsupported', 'This table has generated, identity, or sequence-backed columns. Use a native database dump for its exact structure, or export Data only.');
  }
  if (structure.constraintsStatus.state === 'denied' || structure.indexesStatus.state === 'denied') {
    throw makeError('permission', 'Constraint/index metadata is unavailable. Cannot export a complete table structure.');
  }
  const definitions = structure.columns.map((column) => {
    return `  ${dialect.quoteIdent(column.name)} ${column.type}${column.nullable === false ? ' NOT NULL' : ''}${column.defaultValue !== null ? ` DEFAULT ${column.defaultValue}` : ''}`;
  });
  const pk = structure.columns.filter((column) => column.isPrimaryKey);
  const constraints = structure.constraints.filter((constraint) => constraint.type !== 'PRIMARY KEY' && constraint.type !== 'PRIMARY_KEY_CONSTRAINT');
  if (pk.length) definitions.push(`  PRIMARY KEY (${pk.map((column) => dialect.quoteIdent(column.name)).join(', ')})`);
  for (const constraint of constraints) {
    if (!constraint.definition || !/^(UNIQUE|FOREIGN KEY|CHECK|EXCLUDE)\b/i.test(constraint.definition)) {
      throw makeError('unsupported', `Exact definition of constraint “${constraint.name}” is unavailable. Export Data only or use a native database dump.`);
    }
    definitions.push(`  CONSTRAINT ${dialect.quoteIdent(constraint.name)} ${constraint.definition}`);
  }
  let sql = `CREATE TABLE ${dialect.qualify(structure.object)} (\n${definitions.join(',\n')}\n);\n`;
  for (const index of structure.indexes.filter((index) => !index.primary && !constraints.some((constraint) => constraint.name === index.name))) {
    if (index.definition && /^CREATE\s/i.test(index.definition)) sql += `${index.definition.replace(/;\s*$/, '')};\n`;
    else {
      throw makeError('unsupported', `Exact definition of index “${index.name}” is unavailable. Export Data only or use a native database dump.`);
    }
  }
  return sql;
}

export function parseImport(text: string, format: TableImportFormat, options: TableImportOptions): { columns: string[]; rows: (string | null)[][] } {
  if (format === 'csv') {
    const quote = options.quoteCharacter ?? '"';
    validateCsvSettings(options.delimiter, quote);
    const nulls = options.csvNulls ?? 'both';
    const records: (string | null)[][] = parseCsv(text, {
      bom: true, delimiter: options.delimiter, quote, escape: quote, relax_column_count: false,
      max_record_size: 4 * 1024 * 1024,
      cast: (value, context) => {
        if (context.quoting || (options.headers && context.records === 0)) return value;
        if ((nulls === 'both' || nulls === 'empty') && value === '') return null;
        if ((nulls === 'both' || nulls === 'literal') && value === 'NULL') return null;
        return value;
      },
    });
    if (!records.length) throw makeError('config', 'The file contains no records.');
    const columns = options.headers ? records.shift()!.map((column) => column ?? '') : records[0].map((_, index) => `Column ${index + 1}`);
    if (columns.some((column) => !column.trim()) || new Set(columns).size !== columns.length) throw makeError('config', 'Column names must be non-empty and unique.');
    if (records.some((record) => record.length !== columns.length)) throw makeError('config', 'CSV rows do not match the column count.');
    return { columns, rows: records };
  }
  const value = parseJson(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(value) || !value.length || value.some((record) => !record || typeof record !== 'object' || Array.isArray(record) || isLosslessNumber(record))) {
    throw makeError('config', 'Choose a JSON array of objects, for example [{"id": 1, "name": "Alice"}].');
  }
  const columns = [...new Set(value.flatMap((record) => Object.keys(record)))];
  if (!columns.length) throw makeError('config', 'JSON objects have no fields.');
  const rows = value.map((record) => columns.map((column) => {
    const cell = Object.hasOwn(record, column) ? record[column] : undefined;
    if (cell === null || cell === undefined) return null;
    if (isLosslessNumber(cell)) return cell.value;
    if (typeof cell === 'object') return stringifyJson(cell) ?? 'null';
    return String(cell);
  }));
  return { columns, rows };
}
