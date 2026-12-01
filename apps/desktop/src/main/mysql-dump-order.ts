import { makeError } from '@earthql/core';

const identifier = '(?:\x60(?:\x60\x60|[^\x60])+\x60|[\\w$\\u0080-\\uFFFF]+)';
const trivia = String.raw`(?:\s|--(?=[\x00-\x20\x7f])[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)`;
const header = new RegExp(
  `^(?:(DROP)${trivia}+TABLE(?:${trivia}+IF${trivia}+EXISTS)?|(CREATE)${trivia}+TABLE(?:${trivia}+IF${trivia}+NOT${trivia}+EXISTS)?|(INSERT)${trivia}+INTO)${trivia}+(?:${identifier}${trivia}*\\.${trivia}*)?(${identifier})(?![\\w$\\u0080-\\uFFFF])(?=${trivia}*(?:[;(,]|VALUES\\b|VALUE\\b|SET\\b|SELECT\\b|WITH\\b|TABLE\\b|$))`,
  'i',
);

export interface MysqlDumpOrder {
  drop?: number;
  create?: number;
  insert?: number;
  parents?: Set<string>;
}

/** Record the first operation of each kind without retaining any data statements. */
export function recordMysqlDumpOrder(tables: Map<string, MysqlDumpOrder>, sql: string, statement: number, parents: Set<string>): boolean {
  const command = sql.replace(/^(?:\s+|--(?=[\x00-\x20\x7f])[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)+/, '');
  const match = header.exec(command);
  if (!match) return false;
  const name = match[4].replace(/^`|`$/g, '').replaceAll('``', '`');
  const table = tables.get(name) ?? {};
  if (match[1]) table.drop ??= statement;
  else if (match[2]) {
    table.create ??= statement;
    table.parents = parents;
  } else table.insert ??= statement;
  tables.set(name, table);
  return true;
}

export function validateMysqlDumpOrder(tables: Map<string, MysqlDumpOrder>): void {
  for (const [name, child] of tables) {
    for (const parentName of child.parents ?? []) {
      const parent = tables.get(parentName);
      if (!parent || parentName === name) continue;
      if ((child.drop !== undefined && parent.drop !== undefined && parent.drop < child.drop)
        || (child.create !== undefined && parent.create !== undefined && child.create < parent.create)
        || (child.insert !== undefined && parent.insert !== undefined && child.insert < parent.insert)) {
        throw makeError('config', `The dump processes “${name}” and its foreign key parent “${parentName}” in the wrong order. Export the tables together again with the current EarthQL version, or use a data-only dump ordered by foreign keys. No statements were run.`);
      }
    }
  }
}
