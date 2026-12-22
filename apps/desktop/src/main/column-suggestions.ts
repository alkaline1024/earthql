import { ctxForObject, makeError, type DriverConnection, type ObjectPath } from '@earthql/core';

export async function distinctColumnCount(conn: DriverConnection, object: ObjectPath, column: string): Promise<string> {
  const source = distinctSource(conn, object, column);
  const count = conn.driver === 'mssql' ? 'COUNT_BIG(*)' : 'COUNT(*)';
  const cursor = conn.openCursor({ sql: `SELECT ${count} AS earthql_count FROM (${source}) AS earthql_distinct` }, ctxForObject(object));
  try {
    const chunk = await cursor.fetch(1);
    const value = String(chunk.rows[0]?.[0] ?? '');
    if (!/^\d+$/.test(value)) throw makeError('unknown', 'Could not count distinct values.');
    return value;
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

export async function distinctColumnValues(conn: DriverConnection, object: ObjectPath, column: string, limit: number): Promise<string[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw makeError('config', 'Choose a positive number of values to load.');
  }
  const source = distinctSource(conn, object, column);
  const alias = conn.dialect.quoteIdent('earthql_value');
  const sql = conn.dialect.paginate(source, ` ORDER BY ${alias}`, limit, 0);
  const cursor = conn.openCursor({ sql }, ctxForObject(object));
  try {
    const values = new Set<string>();
    let remaining = limit;
    let serializedBytes = 0;
    while (remaining > 0) {
      const chunk = await cursor.fetch(Math.min(remaining, 500));
      for (const [value] of chunk.rows.slice(0, remaining)) {
        if (value === null || value === undefined) continue;
        if (typeof value === 'object') throw makeError('unsupported', 'Binary values cannot be saved as column suggestions.');
        const text = String(value);
        if (!values.has(text)) {
          serializedBytes += Buffer.byteLength(JSON.stringify(text), 'utf8') + 1;
          // A single import must fit in the renderer's local-storage quota.
          if (serializedBytes > 5 * 1024 * 1024) throw makeError('config', 'These values exceed the local storage capacity. Choose fewer values.');
          values.add(text);
        }
      }
      remaining -= chunk.rows.length;
      if (chunk.done || !chunk.rows.length) break;
    }
    return [...values];
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

function distinctSource(conn: DriverConnection, object: ObjectPath, column: string): string {
  if (typeof column !== 'string' || !column.trim() || typeof object?.name !== 'string' || !object.name.trim()) {
    throw makeError('config', 'Select a table and column.');
  }
  const dialect = conn.dialect;
  const field = dialect.quoteIdent(column);
  return `SELECT DISTINCT ${field} AS ${dialect.quoteIdent('earthql_value')} FROM ${dialect.qualify(object)} WHERE ${field} IS NOT NULL`;
}
