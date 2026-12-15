import type { CompletionSchema, DriverId, ExecContext, TreeNode } from '@earthql/core';
import { localAiTableName } from '../../shared/local-ai';

export interface AiTableMention {
  namespace: string;
  table: string;
  token: string;
  preferred: boolean;
}

const IDENTIFIER = '[\\p{L}\\p{M}\\p{N}_$]';
const MENTION_PREFIX = /(?:^|[\s([{,])@([\p{L}\p{M}\p{N}_$.]*)$/u;
const MENTION_REF = new RegExp('(^|[\\s([{,])@((?:"(?:[^"\\n]|"")*"|' + IDENTIFIER +
  '+)(?:\\.(?:"(?:[^"\\n]|"")*"|' + IDENTIFIER + '+))*)(?![\\p{L}\\p{M}\\p{N}_$"]|\\.[\\p{L}\\p{M}\\p{N}_$"])', 'gu');

export function activeTableMention(text: string, start: number, end: number) {
  if (start !== end) return null;
  const match = MENTION_PREFIX.exec(text.slice(0, start));
  if (!match) return null;
  const suffix = (/^[\p{L}\p{M}\p{N}_$.]*/u.exec(text.slice(end))?.[0] ?? '').replace(/\.+$/, '');
  return { start: start - match[1].length - 1, end: end + suffix.length, query: match[1] };
}

export function aiTableContainer(context: ExecContext, driver: DriverId, defaultNamespace?: string): TreeNode | null {
  if (driver === 'mysql') {
    const database = context.database ?? defaultNamespace;
    return database ? { kind: 'database', name: database, path: {}, hasChildren: true } : null;
  }
  const schema = context.schema ?? defaultNamespace ?? (driver === 'postgres' ? 'public' : driver === 'mssql' ? 'dbo' : undefined);
  const path = driver === 'databricks' ? { catalog: context.catalog } : { database: context.database };
  if (!schema || !(path.catalog || path.database)) return null;
  return { kind: 'schema', name: schema, path, hasChildren: true };
}

export function aiTableMentions(schema: CompletionSchema | null, context: ExecContext, driver: DriverId): AiTableMention[] {
  const preferred = driver === 'mysql' ? context.database : context.schema;
  return Object.entries(schema?.namespaces ?? {}).flatMap(([namespace, tables]) =>
    Object.keys(tables).map((table) => ({
      namespace,
      table,
      token: localAiTableName(driver, context, namespace, table)
        .map((part) => /^[\p{L}\p{M}\p{N}_$]+$/u.test(part) ? part : '"' + part.replaceAll('"', '""') + '"')
        .join('.'),
      preferred: namespace === (preferred ?? schema?.defaultNamespace),
    })),
  );
}

export function findAiTableMentions(tables: AiTableMention[], query: string): AiTableMention[] {
  const term = query.toLowerCase();
  const matches: { table: AiTableMention; rank: number }[] = [];
  for (const table of tables) {
    const name = table.table.toLowerCase();
    const qualified = table.token.toLowerCase();
    if (!name.includes(term) && !qualified.includes(term)) continue;
    const rank = name === term || qualified === term ? 0 : name.startsWith(term) ? 1 : qualified.startsWith(term) ? 2 : 3;
    matches.push({ table, rank });
  }
  return matches.sort((a, b) => a.rank - b.rank || Number(b.table.preferred) - Number(a.table.preferred)
    || a.table.table.localeCompare(b.table.table) || a.table.token.localeCompare(b.table.token))
    .slice(0, 8).map(({ table }) => table);
}

export function resolveAiTableMentions(text: string, tables: AiTableMention[]) {
  if (!text.includes('@')) return { text, mentions: [] };
  const byToken = new Map(tables.map((table) => [table.token, table]));
  const mentions = new Set<AiTableMention>();
  const resolved = text.replace(MENTION_REF, (original, prefix: string, token: string) => {
    const table = byToken.get(token);
    if (!table) return original;
    mentions.add(table);
    return prefix + token;
  });
  return { text: resolved, mentions: [...mentions] };
}
