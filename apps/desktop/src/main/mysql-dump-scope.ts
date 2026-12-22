import { makeError } from '@earthql/core';

export interface MysqlDumpScope { source?: string; hasDdl?: boolean; hasSessionSettings?: boolean; hasTableStatements?: boolean; disabledForeignKeysBeforeTables?: boolean }

/** TablePlus emits versioned, session-local settings before and after table statements. */
export function mysqlDumpSetting(sql: string): string | undefined {
  const command = sql.replace(/^(?:\s+|--(?=[\x00-\x20\x7f])[^\n]*|#[^\n]*|\/\*(?!!|M!)[\s\S]*?\*\/)+/i, '').trim();
  const match = /^\/\*!\d{5,6}\s+(SET\s+[^;]+?)\s*\*\/$/i.exec(command);
  if (!match) return undefined;
  const setting = match[1].trim();
  const variables = '(CHARACTER_SET_CLIENT|CHARACTER_SET_RESULTS|COLLATION_CONNECTION|UNIQUE_CHECKS|FOREIGN_KEY_CHECKS|SQL_MODE|SQL_NOTES)';
  const save = new RegExp('^SET\\s+@OLD_' + variables + '\\s*=\\s*@@\\1(?:\\s*,\\s*\\1\\s*=\\s*(?:0|1|\'NO_AUTO_VALUE_ON_ZERO\'))?$', 'i');
  const restore = new RegExp('^SET\\s+' + variables + '\\s*=\\s*@OLD_\\1$', 'i');
  if (save.test(setting) || restore.test(setting)) return command;
  // The file has already been decoded to Unicode and mysql2 sends UTF-8 bytes.
  if (/^SET\s+NAMES\s+(utf8|utf8mb3|utf8mb4|latin1)(?:\s+COLLATE\s+[a-z0-9_]+)?$/i.test(setting)) return '/*!40101 SET NAMES utf8mb4 */';
  return undefined;
}

/** Move explicit table qualifiers from a single source database to the selected database. */
export function scopeMysqlDumpStatement(sql: string, database: string, scope: MysqlDumpScope, statement: number, parents?: Set<string>): string {
  const unsupported = () => makeError('config', `Import blocked at statement ${statement}. MySQL table dumps support DROP TABLE, CREATE TABLE, and INSERT INTO only, without database switches or executable comments. No statements were run.`);
  const setting = mysqlDumpSetting(sql);
  if (setting) {
    scope.hasSessionSettings = true;
    if (!scope.hasTableStatements && /,\s*FOREIGN_KEY_CHECKS\s*=\s*0\b/i.test(setting)) scope.disabledForeignKeysBeforeTables = true;
    return setting;
  }
  scope.hasTableStatements = true;
  const tokens = /[\t-\r ]+|--(?=[\x00-\x20\x7f])[^\n]*|#[^\n]*|\/\*|['"`]|[\w$\u0080-\uFFFF]+|./sy;
  const prefix: string[] = [];
  let identifier: { name: string; start: number; end: number; previous: string } | undefined;
  let previous = '';
  let rewritten = '';
  let copied = 0;
  let qualifiedParent = false;

  for (let match = tokens.exec(sql); match; match = tokens.exec(sql)) {
    const token = match[0];
    if (/^[\t-\r #]/.test(token) || token.startsWith('--')) continue;
    if (token === '/*') {
      if (/^(?:!|M!)/i.test(sql.slice(tokens.lastIndex, tokens.lastIndex + 2))) throw unsupported();
      const end = sql.indexOf('*/', tokens.lastIndex);
      if (end < 0) throw unsupported();
      tokens.lastIndex = end + 2;
      continue;
    }

    if (prefix.length < 2) prefix.push(token.toUpperCase());
    if (token === '.') {
      // A dot after a name qualifies an object. Digits before a dot can be a decimal literal.
      if (identifier) {
        const command = prefix.join(' ');
        const tablePosition = identifier.previous === 'REFERENCES'
          || (command === 'INSERT INTO' && identifier.previous === 'INTO')
          || (command.endsWith(' TABLE') && ['TABLE', 'EXISTS'].includes(identifier.previous))
          || (command === 'DROP TABLE' && identifier.previous === ',');
        if (!tablePosition) throw makeError('config', `Import blocked at statement ${statement}. A qualified name appears outside a supported table reference.`);
        if (scope.source !== undefined && scope.source !== identifier.name) {
          throw makeError('config', `Import blocked at statement ${statement}. The dump references multiple databases (“${scope.source}” and “${identifier.name}”). Export one database at a time.`);
        }
        scope.source = identifier.name;
        qualifiedParent = identifier.previous === 'REFERENCES';
        if (identifier.name !== database) {
          rewritten += sql.slice(copied, identifier.start) + '`' + database.replaceAll('`', '``') + '`';
          copied = identifier.end;
        }
      }
      identifier = undefined;
      previous = '.';
      continue;
    }
    if (token === ';') throw unsupported();

    if (parents && identifier && (identifier.previous === 'REFERENCES' || (qualifiedParent && identifier.previous === '.')) && token === '(') {
      parents.add(identifier.name);
    }
    if (previous !== '.') qualifiedParent = false;

    let name = /^[\w$\u0080-\uFFFF]+$/.test(token) && !/^\d+$/.test(token) ? token : undefined;
    if (token === "'" || token === '"' || token === '`') {
      // Read escaped and doubled quotes without scanning the contents of large values as SQL.
      const quote = token === "'" ? /['\\]/g : token === '"' ? /["\\]/g : /`/g;
      const start = tokens.lastIndex;
      quote.lastIndex = start;
      for (;;) {
        const close = quote.exec(sql);
        if (!close) throw unsupported();
        if (close[0] === '\\' || sql[quote.lastIndex] === token) {
          quote.lastIndex++;
          continue;
        }
        if (token !== "'") name = sql.slice(start, close.index).replaceAll(token + token, token);
        tokens.lastIndex = quote.lastIndex;
        break;
      }
    }
    identifier = name === undefined ? undefined : { name, start: match.index, end: tokens.lastIndex, previous };
    previous = token.toUpperCase();
  }

  const command = prefix.join(' ');
  if (!['DROP TABLE', 'CREATE TABLE', 'INSERT INTO'].includes(command)) throw unsupported();
  if (command !== 'INSERT INTO') scope.hasDdl = true;
  return copied ? rewritten + sql.slice(copied) : sql;
}
