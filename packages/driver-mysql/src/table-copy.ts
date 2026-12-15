import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2';
import { makeError } from '@earthql/core';

export interface MysqlTableCopy {
  sourceDatabase: string;
  targetDatabase: string;
  tables: string[];
}

type Client = ReturnType<Connection['promise']>;
interface CopyColumn extends RowDataPacket { name: string; type: string; extra: string }
interface ForeignColumn extends RowDataPacket { name: string; child: string; database: string; parent: string; column: string }

const spatialTypes = new Set(['geometry', 'point', 'linestring', 'polygon', 'multipoint', 'multilinestring', 'multipolygon', 'geometrycollection', 'geomcollection']);
const q = (name: string) => '`' + name.replaceAll('`', '``') + '`';
const qualified = (database: string, table: string) => `${q(database)}.${q(table)}`;

async function tableDefinition(client: Client, database: string, table: string) {
  const label = qualified(database, table);
  const [metadata] = await client.execute<RowDataPacket[]>(`
    SELECT ENGINE AS engine FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND TABLE_TYPE = 'BASE TABLE'`, [database, table]);
  if (!metadata.length) throw makeError('not_found', `Table ${label} is missing or its metadata is unavailable.`);
  if (metadata[0].engine !== 'InnoDB') throw makeError('unsupported', `Table ${label} must use InnoDB to be copied.`);
  const [[definition]] = await client.query<RowDataPacket[]>(`SHOW CREATE TABLE ${label}`);
  const ddl: string | undefined = definition?.['Create Table'];
  if (!ddl) throw makeError('unsupported', `Could not read the definition of ${label}.`);
  // SHOW CREATE prints the next identity value as a table option. It is runtime state.
  return ddl.replace(/^(\) ENGINE=\w+) AUTO_INCREMENT=\d+\b/m, '$1');
}

async function checkTargetTriggers(client: Client, database: string, table: string, grantee: string) {
  // TRIGGERS hides rows from accounts without TRIGGER, so an empty result alone is insufficient.
  const [permissions] = await client.execute<RowDataPacket[]>(`
    SELECT 1 FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ? AND PRIVILEGE_TYPE = 'TRIGGER'
    UNION ALL SELECT 1 FROM information_schema.SCHEMA_PRIVILEGES
      WHERE GRANTEE = ? AND PRIVILEGE_TYPE = 'TRIGGER' AND TABLE_SCHEMA = ?
    UNION ALL SELECT 1 FROM information_schema.TABLE_PRIVILEGES
      WHERE GRANTEE = ? AND PRIVILEGE_TYPE = 'TRIGGER' AND TABLE_SCHEMA = ? AND TABLE_NAME = ?
    LIMIT 1`, [grantee, grantee, database, grantee, database, table]);
  const label = qualified(database, table);
  if (!permissions.length) throw makeError('permission', `The destination account needs a direct TRIGGER privilege to verify that ${label} can be copied safely.`);
  const [triggers] = await client.execute<RowDataPacket[]>(`
    SELECT 1 FROM information_schema.TRIGGERS
    WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? AND EVENT_MANIPULATION = 'INSERT' LIMIT 1`, [database, table]);
  if (triggers.length) throw makeError('unsupported', `Destination table ${label} has an INSERT trigger. Copy requires an insert that preserves the source rows.`);
}

async function tableForeignKeys(client: Client, database: string, table: string) {
  const [columns] = await client.execute<ForeignColumn[]>(`
    SELECT CONSTRAINT_NAME AS name, COLUMN_NAME AS child, REFERENCED_TABLE_SCHEMA AS \`database\`,
           REFERENCED_TABLE_NAME AS parent, REFERENCED_COLUMN_NAME AS \`column\`
    FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
    ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`, [database, table]);
  const keys = new Map<string, ForeignColumn[]>();
  for (const column of columns) {
    const key = keys.get(column.name) ?? [];
    key.push(column);
    keys.set(column.name, key);
  }
  return keys;
}

async function verifyForeignKeys(client: Client, database: string, table: string, keys: Map<string, ForeignColumn[]>) {
  for (const [name, columns] of keys) {
    const first = columns[0];
    const from = qualified(database, table);
    const parent = qualified(first.database, first.parent);
    const matches = columns.map(({ child, column }) => `c.${q(child)} = p.${q(column)}`).join(' AND ');
    const present = columns.map(({ child }) => `c.${q(child)} IS NOT NULL`).join(' AND ');
    // MATCH SIMPLE exempts any child key containing NULL. Lock matched parents until commit.
    const [missing] = await client.query<RowDataPacket[]>(`
      SELECT 1 FROM ${from} AS c LEFT JOIN ${parent} AS p ON ${matches}
      WHERE ${present} AND p.${q(first.column)} IS NULL LIMIT 1`);
    if (missing.length) throw makeError('config', `Foreign key ${name} on ${from} has no matching row in ${parent}. The copy was rolled back.`);
  }
}

type CopyValue = string | number | Buffer | null;

async function writeTable(source: Connection, target: Client, copy: MysqlTableCopy, table: string, columns: CopyColumn[]) {
  const names = columns.map(({ name }) => q(name)).join(', ');
  const expressions = columns.map(({ name, type }) => type === 'bit' ? `CAST(${q(name)} AS UNSIGNED)` : q(name)).join(', ');
  const selection = source.query({
    sql: `SELECT ${expressions} FROM ${qualified(copy.sourceDatabase, table)}`, rowsAsArray: true,
  }).stream({ highWaterMark: 16 });
  const statement = `INSERT INTO ${qualified(copy.targetDatabase, table)} (${names}) VALUES `;
  const values = '(' + columns.map(({ type }) => type === 'bit' ? 'CAST(? AS UNSIGNED)' : '?').join(', ') + ')';
  const rowLimit = Math.min(100, Math.floor(60000 / columns.length));
  let batch: CopyValue[][] = [];
  let bytes = 0;
  let total = 0;
  const flush = async () => {
    if (!batch.length) return;
    const [result] = await target.execute<ResultSetHeader>(statement + batch.map(() => values).join(', '), batch.flat());
    if (result.warningStatus || result.affectedRows !== batch.length) {
      throw makeError('config', `MySQL could not copy all row values exactly into ${qualified(copy.targetDatabase, table)}.`);
    }
    total += result.affectedRows;
    batch = [];
    bytes = 0;
  };
  for await (const row of selection as AsyncIterable<CopyValue[]>) {
    const rowBytes = row.reduce<number>((total, value) => total + (typeof value === 'string' ? Buffer.byteLength(value)
      : Buffer.isBuffer(value) ? value.length : 8) + 8, 0);
    if (batch.length >= rowLimit || bytes + rowBytes > 256 * 1024) await flush();
    batch.push(row);
    bytes += rowBytes;
  }
  await flush();
  return total;
}

export async function copyInnoDbTables(
  openSource: () => Connection,
  openTarget: () => Connection,
  copy: MysqlTableCopy,
  write: boolean,
  targetError: (error: unknown) => string,
) {
  const source = openSource();
  let target: Connection | undefined;
  let writing = false;
  let committing = false;
  try {
    target = openTarget();
    const read = source.promise();
    const dest = target.promise();
    const { sourceDatabase, targetDatabase, tables } = copy;
    // Fresh sessions isolate mode changes from SQL tabs and pooled connections.
    for (const [client, database] of [[read, sourceDatabase], [dest, targetDatabase]] as const) {
      await client.query(`USE ${q(database)}`);
      await client.query("SET SESSION time_zone = '+00:00', sql_quote_show_create = 1");
    }
    await read.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    if (write) {
      // InnoDB takes shared row and gap locks on reads in this transaction.
      // This protects the empty tables and FK parents with the destination's SELECT privilege.
      await dest.query('SET SESSION autocommit = 0');
      await dest.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    }
    await read.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    await dest.query(write ? 'START TRANSACTION' : 'START TRANSACTION READ ONLY');
    const [[account]] = await dest.query<RowDataPacket[]>('SELECT CURRENT_USER() AS account');
    const identity = String(account.account);
    const at = identity.lastIndexOf('@');
    const grantee = `'${identity.slice(0, at).replaceAll("'", "''")}'@'${identity.slice(at + 1).replaceAll("'", "''")}'`;
    const plan = [];
    for (const table of [...tables].sort()) {
      const from = qualified(sourceDatabase, table);
      const to = qualified(targetDatabase, table);
      // Hold metadata locks across validation and writes. A locking read also reserves the empty key range.
      await read.query(`SELECT 1 FROM ${from} LIMIT 0`);
      const [existing] = await dest.query<RowDataPacket[]>(`SELECT 1 FROM ${to} LIMIT 1`);
      const sourceDdl = await tableDefinition(read, sourceDatabase, table);
      const targetDdl = await tableDefinition(dest, targetDatabase, table);
      if (sourceDdl !== targetDdl) {
        const targetLines = targetDdl.split('\n');
        const difference = sourceDdl.split('\n').findIndex((line, index) => line !== targetLines[index]);
        throw makeError('config', `Structure mismatch for ${q(table)} (definition line ${difference + 1}). Compare the source and destination table definitions before copying.`);
      }
      if (existing.length) throw makeError('config', `Destination table ${to} must be empty.`);
      await checkTargetTriggers(dest, targetDatabase, table, grantee);
      const [metadata] = await read.execute<CopyColumn[]>(`
        SELECT COLUMN_NAME AS name, DATA_TYPE AS type, EXTRA AS extra
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [sourceDatabase, table]);
      const columns = metadata.filter(({ extra }) => !/\b(?:VIRTUAL|STORED|PERSISTENT) GENERATED\b/i.test(extra));
      if (!columns.length || columns.some(({ type }) => spatialTypes.has(type))) {
        throw makeError('unsupported', `Table ${from} has spatial columns or no writable columns.`);
      }
      const keys = await tableForeignKeys(dest, targetDatabase, table);
      for (const [first] of keys.values()) {
        // Confirm that the parent is visible and transactional before any writes.
        await dest.query(`SELECT 1 FROM ${qualified(first.database, first.parent)} LIMIT 0`);
        await tableDefinition(dest, first.database, first.parent);
      }
      plan.push({ table, columns, keys });
    }
    if (!write) return 0;
    await dest.query(`SET SESSION foreign_key_checks = 0, unique_checks = 1,
      sql_mode = CONCAT_WS(',', NULLIF(@@SESSION.sql_mode, ''), 'STRICT_ALL_TABLES', 'NO_AUTO_VALUE_ON_ZERO')`);
    writing = true;
    let rows = 0;
    for (const { table, columns } of plan) rows += await writeTable(source, dest, copy, table, columns);
    for (const { table, keys } of plan) await verifyForeignKeys(dest, targetDatabase, table, keys);
    committing = true;
    await dest.query('COMMIT AND NO CHAIN NO RELEASE');
    return rows;
  } catch (error) {
    if (writing && target) {
      try { await target.promise().query('ROLLBACK AND NO CHAIN NO RELEASE'); }
      catch {
        if (committing) throw makeError('outcome_unknown', 'The destination did not confirm whether the copy committed. Check its tables before retrying.');
      }
      if (committing && ['network', 'timeout', 'cancelled'].includes(targetError(error))) {
        throw makeError('outcome_unknown', 'The destination did not confirm whether the copy committed. Check its tables before retrying.');
      }
    }
    throw error;
  } finally {
    source.destroy();
    target?.destroy();
  }
}
