import { makeError, redactInfo } from '@earthql/core';
import { copyMysqlTables } from '@earthql/driver-mysql';
import type { TableCopyRequest } from '../shared/api';
import type { SessionManager } from './sessions';

const validName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 64 && !value.includes('\0');

export async function transferTables(
  sessions: Pick<SessionManager, 'get'>,
  request: TableCopyRequest,
  confirm?: (target: string) => Promise<void>,
): Promise<number> {
  if (!request || typeof request.sourceId !== 'string' || typeof request.targetId !== 'string'
    || request.sourceId === request.targetId || !validName(request.sourceDatabase) || !validName(request.targetDatabase)
    || !Array.isArray(request.tables) || !request.tables.length || !request.tables.every(validName)
    || new Set(request.tables).size !== request.tables.length) {
    throw makeError('config', 'Choose tables from one source database and a different destination connection.');
  }
  const source = sessions.get(request.sourceId);
  const target = sessions.get(request.targetId);
  if (source.conn.driver !== 'mysql' || target.conn.driver !== 'mysql') {
    throw makeError('unsupported', 'Copy to Connection currently supports MySQL to MySQL.');
  }
  if ((source.scope && source.scope.name !== request.sourceDatabase) ||
      (target.scope && target.scope.name !== request.targetDatabase) ||
      (source.profile.id === target.profile.id && request.sourceDatabase === request.targetDatabase)) {
    throw makeError('config', 'Choose a destination database different from the source and within the connection scope.');
  }
  if (confirm) {
    await confirm(request.targetId);
    if (sessions.get(request.sourceId) !== source || sessions.get(request.targetId) !== target) {
      throw makeError('cancelled', 'A connection changed while waiting to copy. Check the tables again.');
    }
  }
  try {
    return await copyMysqlTables(source.conn, target.conn, request, !!confirm);
  } catch (error) {
    throw redactInfo(target.conn.classifyError(error), Object.values(source.secrets));
  }
}
