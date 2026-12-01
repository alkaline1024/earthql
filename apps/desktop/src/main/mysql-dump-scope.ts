import { makeError } from '@earthql/core';

export interface MysqlDumpScope { source?: string; hasDdl?: boolean }

/** Move explicit table qualifiers from a single source database to the selected database. */
export function scopeMysqlDumpStatement(sql: string, database: string, scope: MysqlDumpScope, statement: number, parents?: Set<string>): string {
  const unsupported = () => makeError('config', `Import blocked at statement ${statement}. MySQL table dumps support DROP TABLE, CREATE TABLE, and INSERT INTO only, without database switches or executable comments. No statements were run.`);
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
