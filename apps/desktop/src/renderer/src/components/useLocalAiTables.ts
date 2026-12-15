import { useEffect, useMemo, useRef, useState } from 'react';
import type { CompletionSchema, DriverId, ExecContext, ObjectPath } from '@earthql/core';
import { api } from '../api';
import { aiTableContainer, aiTableMentions, resolveAiTableMentions } from '../local-ai-table-mentions';

export function useLocalAiTables(profileId: string, driver: DriverId, context: ExecContext, schema: CompletionSchema | null) {
  const [extraTables, setExtraTables] = useState<CompletionSchema>();
  const [searchingTables, setSearchingTables] = useState(false);
  const searchVersion = useRef(0);
  useEffect(() => {
    searchVersion.current += 1;
    setExtraTables(undefined);
    setSearchingTables(false);
    return () => { searchVersion.current += 1; };
  }, [profileId, driver, context.catalog, context.database, context.schema]);
  const tables = useMemo(() => {
    const matches = aiTableMentions(schema, context, driver);
    const extras = aiTableMentions(extraTables ?? null, context, driver);
    const indexed = new Set(matches.map((table) => table.token));
    return [...matches, ...extras.filter((table) => !indexed.has(table.token))];
  }, [schema, extraTables, context, driver]);

  async function searchTables() {
    if ((schema && !schema.truncated) || extraTables || searchingTables) return;
    const container = aiTableContainer(context, driver, schema?.defaultNamespace);
    if (!container) return;
    const version = searchVersion.current;
    setSearchingTables(true);
    try {
      const nodes = await api.meta.children(profileId, container);
      const objects = nodes.filter((node) => node.kind === 'table' || node.kind === 'view').map((node) => [node.name, []]);
      if (version === searchVersion.current) setExtraTables({ namespaces: { [container.name]: Object.fromEntries(objects) }, truncated: false });
    } finally {
      if (version === searchVersion.current) setSearchingTables(false);
    }
  }
  return { tables, searchingTables, searchTables };
}

export async function resolveLocalAiSchema(prompt: string, tables: ReturnType<typeof aiTableMentions>,
  schema: CompletionSchema | null, context: ExecContext, driver: DriverId, loadTableColumns: (object: ObjectPath) => Promise<string[]>) {
  const tablePrompt = resolveAiTableMentions(prompt, tables);
  const namespaces: CompletionSchema['namespaces'] = Object.assign(Object.create(null), schema?.namespaces);
  await Promise.all(tablePrompt.mentions.filter(({ namespace, table }) => {
    const objects = Object.hasOwn(namespaces, namespace) ? namespaces[namespace] : {};
    return !Object.hasOwn(objects, table);
  }).slice(0, 8).map(async ({ namespace, table }) => {
    const object = driver === 'mysql' ? { database: namespace, name: table }
      : { catalog: context.catalog, database: context.database, schema: namespace, name: table };
    const columns = await loadTableColumns(object);
    const existing = Object.hasOwn(namespaces, namespace) ? namespaces[namespace] : {};
    namespaces[namespace] = { ...existing, [table]: columns };
  }));
  return { ...tablePrompt, schema: { namespaces, truncated: !!schema?.truncated, defaultNamespace: schema?.defaultNamespace } };
}
