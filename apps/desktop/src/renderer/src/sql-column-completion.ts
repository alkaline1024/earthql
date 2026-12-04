import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { describePath, type CompletionSchema, type DriverId, type ExecContext, type ObjectPath } from '@earthql/core';
import { sqlTablesInScope } from './sql-table-link';

interface ColumnCompletionOptions {
  driver: DriverId;
  context: ExecContext;
  schema: CompletionSchema | null;
  loadColumns?: (object: ObjectPath) => Promise<string[]>;
}

function cachedColumns(object: ObjectPath, options: ColumnCompletionOptions): string[] | undefined {
  const { context, driver, schema } = options;
  if ((driver === 'mssql' && object.database !== context.database) ||
      (driver === 'databricks' && object.catalog !== context.catalog)) return undefined;
  const namespace = driver === 'mysql' ? object.database : object.schema;
  if (!namespace || !schema || !Object.hasOwn(schema.namespaces, namespace)) return undefined;
  const tables = schema.namespaces[namespace];
  return Object.hasOwn(tables, object.name) ? tables[object.name] : undefined;
}

function columnSql(name: string, driver: DriverId): string {
  if (/^[a-z_][a-z0-9_$]*$/i.test(name) && (driver !== 'postgres' || name === name.toLowerCase())) return name;
  const quote = driver === 'mssql' ? ']' : driver === 'postgres' ? '"' : '`';
  return (driver === 'mssql' ? '[' : quote) + name.replaceAll(quote, quote + quote) + quote;
}

export async function completeQueryColumns(completion: CompletionContext, options: ColumnCompletionOptions): Promise<CompletionResult | null> {
  const { state, pos } = completion;
  const { driver, context, loadColumns } = options;
  const token = syntaxTree(state).resolveInner(pos, -1);
  if (['String', 'LineComment', 'BlockComment', 'QuotedIdentifier'].includes(token.name)) return null;
  const word = completion.matchBefore(/[\p{L}\p{N}_$]+/u);
  const from = word?.from ?? pos;
  const qualifier = /([\p{L}\p{N}_$]+)\.$/u.exec(state.sliceDoc(Math.max(0, from - 256), from))?.[1];
  if (!word && !qualifier && !completion.explicit) return null;
  if (!qualifier && from > 0 && state.sliceDoc(from - 1, from) === '.') return null;

  const references = sqlTablesInScope(state, pos, driver, context);
  if (references.some((table) => pos >= table.from && pos <= table.to)) return null;
  const tables = references.filter(({ object, alias }) =>
    !qualifier || (alias ?? object.name).toLowerCase() === qualifier.toLowerCase());
  if (!tables.length) return null;

  const columns = await Promise.all(tables.map(({ object }) =>
    cachedColumns(object, options) ?? loadColumns?.(object).catch(() => []) ?? []));
  if (completion.aborted) return null;
  const items = new Map<string, Completion>();
  tables.forEach(({ object, alias }, index) => {
    for (const name of columns[index]) {
      if (items.has(name)) continue;
      items.set(name, {
        label: name,
        apply: columnSql(name, driver),
        type: 'property',
        detail: alias ? `${describePath(object)} as ${alias}` : describePath(object),
        boost: 2,
      });
    }
  });
  return items.size ? { from, options: [...items.values()], validFor: /^[\p{L}\p{N}_$]*$/u } : null;
}
