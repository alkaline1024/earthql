import { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { describePath, leadingKeyword, splitStatements, type CompletionSchema, type DriverId, type ExecContext,
  type ObjectPath, type TableStructure } from '@earthql/core';
import { localAiSchema, rankLocalAiTables, type LocalAiRequest } from '../../shared/local-ai';
import { resolveLocalAiSchema } from './components/useLocalAiTables';
import type { AiTableMention } from './local-ai-table-mentions';
import { SQL_EDITOR_DIALECTS } from './sql-dialects';
import { sqlTablesAtScope } from './sql-table-link';

function tablesInStatement({ state, tree }: ReturnType<typeof parseSql>, driver: DriverId, context: ExecContext) {
  return sqlTablesAtScope(state, tree.topNode.getChild('Statement'), driver, context);
}

const tableKey = (object: ObjectPath) => JSON.stringify([object.catalog, object.database, object.schema, object.name]);
const inContext = (object: ObjectPath, context: ExecContext, driver: DriverId) =>
  driver === 'mysql' || (driver === 'databricks' ? object.catalog === context.catalog : object.database === context.database);
const namespaceOf = (object: ObjectPath, driver: DriverId) => driver === 'mysql' ? object.database : object.schema;
const tableIn = (context: ExecContext, driver: DriverId, namespace: string, name: string): ObjectPath =>
  driver === 'mysql' ? { database: namespace, name } :
    driver === 'databricks' ? { catalog: context.catalog, schema: namespace, name } :
      { database: context.database, schema: namespace, name };

function parseSql(text: string, driver: DriverId) {
  return { state: EditorState.create({ doc: text }), tree: SQL_EDITOR_DIALECTS[driver].language.parser.parse(text) };
}

export async function groundLocalAi({
  prompt, existingSql = '', tables, schema, context, driver, loadStructure,
}: {
  prompt: string;
  existingSql?: string;
  tables: AiTableMention[];
  schema: CompletionSchema | null;
  context: ExecContext;
  driver: DriverId;
  loadStructure: (object: ObjectPath) => Promise<TableStructure>;
}) {
  if (schema?.defaultNamespace) {
    if (driver === 'mysql' && !context.database) context = { ...context, database: schema.defaultNamespace };
    if (driver !== 'mysql' && !context.schema) context = { ...context, schema: schema.defaultNamespace };
  }
  const loads = new Map<string, Promise<TableStructure>>();
  function load(object: ObjectPath) {
    const key = tableKey(object);
    const prior = loads.get(key);
    if (prior) return prior;
    const pending = loadStructure(object);
    loads.set(key, pending);
    return pending;
  }

  const base = await resolveLocalAiSchema(prompt, tables, schema, context, driver, async (object) => {
    const structure = await load(object);
    if (structure.columnsStatus.state !== 'ok' && 'message' in structure.columnsStatus) {
      throw new Error(structure.columnsStatus.message);
    }
    return structure.columns.map(({ name }) => name);
  });
  const references = splitStatements(existingSql, driver).flatMap(({ sql: statement }) =>
    tablesInStatement(parseSql(statement, driver), driver, context).map(({ object }) => object));
  const explicit = base.mentions.map(({ namespace, table }) => tableIn(context, driver, namespace, table));
  const inferred = rankLocalAiTables(base.schema, context, driver, base.text)
    .filter(({ score }) => score >= 5).slice(0, 4)
    .map(({ namespace, table }) => tableIn(context, driver, namespace, table));
  const candidates = [...new Map([...references, ...explicit, ...inferred].map((object) => [tableKey(object), object])).values()].slice(0, 8);
  const structures = new Map<string, TableStructure>();
  const results = await Promise.allSettled(candidates.map(load));
  const evidence: string[] = [];
  const related = new Map<string, ObjectPath>();
  results.forEach((result, index) => {
    const object = candidates[index];
    if (result.status === 'rejected' || result.value.columnsStatus.state !== 'ok') return;
    const info = result.value;
    structures.set(tableKey(object), info);
    const primaryKey = info.columns.filter((column) => column.isPrimaryKey).map(({ name }) => name);
    const foreignKeys = info.constraints.flatMap(({ columns, foreignTarget }) => {
      if (!foreignTarget) return [];
      related.set(tableKey(foreignTarget.object), foreignTarget.object);
      return [{ columns, target: describePath(foreignTarget.object), targetColumns: foreignTarget.columns }];
    });
    // Full names retain the database/catalog for cross-namespace references.
    evidence.push(JSON.stringify({ table: describePath(object), columns: info.columns.map(({ name }) => name),
      columnsComplete: true, ...(primaryKey.length ? { primaryKey } : {}),
      ...(foreignKeys.length ? { foreignKeys } : {}) }));
  });
  const foreignTargets = [...related.values()].filter((object) => !loads.has(tableKey(object))).slice(0, 3);
  const targets = await Promise.allSettled(foreignTargets.map(load));
  targets.forEach((result, index) => {
    if (result.status !== 'fulfilled' || result.value.columnsStatus.state !== 'ok') return;
    const object = foreignTargets[index];
    structures.set(tableKey(object), result.value);
    evidence.push(JSON.stringify({ table: describePath(object),
      columns: result.value.columns.map(({ name }) => name), columnsComplete: true }));
  });

  const names = [...candidates, ...foreignTargets].filter((object) => inContext(object, context, driver)).flatMap((object) => {
    const namespace = namespaceOf(object, driver);
    return namespace ? [{ namespace, table: object.name }] : [];
  });
  return {
    prompt: base.text,
    schema: localAiSchema(base.schema, context, driver, base.text, names, evidence),
    context,
    structure: (object: ObjectPath) => structures.get(tableKey(object)),
    columns(object: ObjectPath): string[] | undefined {
      const info = structures.get(tableKey(object));
      if (info) return info.columns.map(({ name }) => name);
      if (!schema || schema.truncated || !inContext(object, context, driver)) return;
      const namespace = namespaceOf(object, driver);
      const index = namespace && Object.hasOwn(schema.namespaces, namespace) ? schema.namespaces[namespace] : undefined;
      return index && Object.hasOwn(index, object.name) ? index[object.name] : undefined;
    },
  };
}

type GroundedSchema = Awaited<ReturnType<typeof groundLocalAi>>;
const isIdentifier = (node?: SyntaxNode) => node?.name === 'Identifier' || node?.name === 'QuotedIdentifier';

function unquote(text: string, driver: DriverId) {
  const quote = text[0];
  if (quote === '[') return text.slice(1, -1).replaceAll(']]', ']');
  if (quote === '"' || quote === '`') return text.slice(1, -1).replaceAll(quote + quote, quote);
  return driver === 'postgres' ? text.toLowerCase() : text;
}

type Relation = ReturnType<typeof sqlTablesAtScope>[number] & { columns: string[] | undefined };

function commaList(tokens: SyntaxNode[], token: (node: SyntaxNode) => string) {
  const items: SyntaxNode[][] = [[]];
  for (const node of tokens) {
    if (token(node) === ',') items.push([]);
    else items[items.length - 1].push(node);
  }
  return items;
}

function groupingIssues(parts: SyntaxNode[], from: number, token: (node?: SyntaxNode) => string,
  relations: Relation[], driver: DriverId, grounding: GroundedSchema, equal: (a: string, b: string) => boolean,
): string[] {
  const group = parts.findIndex((node, index) => index > from && /^GROUP$/i.test(token(node)) && /^BY$/i.test(token(parts[index + 1])));
  if (group < 0) return [];
  const end = parts.findIndex((node, index) => index > group + 1 && /^(HAVING|ORDER|LIMIT|OFFSET|FETCH|FOR|QUALIFY|WINDOW|WITH)$/i.test(token(node)));
  if (/^WITH$/i.test(token(parts[end]))) return []; // WITH ROLLUP changes functional dependency rules.
  function resolve(node?: SyntaxNode) {
    if (!node) return;
    const fields = node.name === 'CompositeIdentifier'
      ? [...node.getChildren('Identifier'), ...node.getChildren('QuotedIdentifier')].sort((a, b) => a.from - b.from)
      : isIdentifier(node) ? [node] : [];
    if (!fields.length || fields.length > 2) return;
    const column = unquote(token(fields.at(-1)), driver);
    const qualifier = fields.length === 2 ? unquote(token(fields[0]), driver) : undefined;
    const matches = qualifier ? relations.filter(({ alias, object }) => equal(alias ?? object.name, qualifier)) : relations;
    if (matches.some(({ columns }) => !columns)) return;
    const owners = matches.filter(({ columns }) => columns?.some((name) => equal(name, column)));
    if (owners.length === 1) return { relation: owners[0], column, sql: token(node) };
  }
  const startsWithModifier = /^(DISTINCT|ALL)$/i.test(token(parts[1]));
  const projections = commaList(parts.slice(startsWithModifier ? 2 : 1, from), token).map((nodes) => {
    const as = nodes.length === 3 && /^AS$/i.test(token(nodes[1]));
    const implicitAlias = nodes.length === 2 && isIdentifier(nodes[1]);
    const alias = as || implicitAlias ? unquote(token(nodes.at(-1)), driver) : undefined;
    const ref = nodes.length === 1 || alias ? resolve(nodes[0]) : undefined;
    return { ref, alias };
  });
  const keys = commaList(parts.slice(group + 2, end < 0 ? undefined : end), token).map(([node, ...rest]) => {
    if (rest.length || !node) return;
    const value = token(node);
    if (driver !== 'mssql' && /^[1-9]\d*$/.test(value)) return projections[Number(value) - 1]?.ref;
    const column = resolve(node);
    if (driver === 'mssql' || node.name === 'CompositeIdentifier') return column;
    const aliases = projections.filter(({ alias }) => alias && equal(alias, unquote(value, driver)));
    if (!aliases.length) return column;
    const aliased = aliases.length === 1 ? aliases[0].ref : undefined;
    if (column && aliased && (column.relation !== aliased.relation || !equal(column.column, aliased.column))) return;
    return column ?? aliased;
  });
  if (keys.some((key) => !key)) return []; // Expressions and grouping sets need the database's own analysis.
  const grouped = keys.filter((key) => key !== undefined);
  if (driver === 'mysql') {
    const where = parts.findIndex((node, index) => index > from && /^WHERE$/i.test(token(node)));
    // Predicates can make additional columns single-valued or equivalent to a group key.
    if (where >= 0 && parts.slice(where + 1, group).some((node) =>
      /^(=|<=>)$/.test(token(node)) || node.name === 'Parens')) return [];
    const source = parts.slice(from + 1, where < 0 ? group : where);
    if (source.some((node, index) => {
      if (node.name === 'Parens' || /^USING$/i.test(token(node))) return true;
      if (/^(=|<=>)$/.test(token(node))) {
        const left = resolve(source[index - 1]);
        const right = resolve(source[index + 1]);
        return !left || !right || left.relation === right.relation;
      }
      const ref = resolve(node);
      return ref && grouped.some((key) => key.relation === ref.relation && equal(key.column, ref.column));
    })) return [];
  }
  return projections.flatMap(({ ref }) => {
    if (!ref || grouped.some(({ relation }) => relation !== ref.relation)) return [];
    const hasGroupedColumn = (name: string) => grouped.some(({ column }) => equal(column, name));
    if (hasGroupedColumn(ref.column)) return [];
    if (driver === 'mysql' || driver === 'postgres') {
      const structure = grounding.structure(ref.relation.object);
      if (!structure) return [];
      const primaryKey = structure.columns.filter(({ isPrimaryKey }) => isPrimaryKey).map(({ name }) => name);
      const uniqueKeys = driver === 'mysql' ? structure.indexes.filter(({ unique }) => unique).map(({ columns }) => columns) : [];
      if (driver === 'mysql' && !['ok', 'empty'].includes(structure.indexesStatus.state)) return [];
      if ([primaryKey, ...uniqueKeys].some((key) => key.length > 0 && key.every(hasGroupedColumn))) return [];
    }
    return ['Selected column ' + ref.sql + ' is neither grouped nor aggregated. Check GROUP BY for ' + ref.sql + ' while preserving the requested grouping level.'];
  });
}

function sqlIssues(text: string, input: LocalAiRequest, grounding: GroundedSchema): string[] {
  const { driver } = input;
  const issues = new Set<string>();
  const originalGroupedStatements = input.mode === 'edit'
    ? new Set(splitStatements(input.sql, driver).map(({ sql }) => sqlTokens(sql, driver)))
    : undefined;
  const equal = (column: string, name: string) => driver === 'postgres' ? column === name : column.toLowerCase() === name.toLowerCase();
  for (const { sql: statement } of splitStatements(text, driver)) {
    if (leadingKeyword(statement, driver) !== 'SELECT') continue;
    const parsed = parseSql(statement, driver);
    const { state, tree } = parsed;
    const root = tree.topNode.getChild('Statement');
    if (!root) continue;
    const references = tablesInStatement(parsed, driver, grounding.context);
    const parts: SyntaxNode[] = [];
    for (let child = root.firstChild; child; child = child.nextSibling) {
      if (!child.name.endsWith('Comment')) parts.push(child);
    }
    const token = (node: (typeof parts)[number] | undefined) => node ? state.sliceDoc(node.from, node.to) : '';
    // Leave derived relations, unions and other complex scopes to the database.
    if (!references.length || parts.some((part) => /^(UNION|EXCEPT|INTERSECT)$/i.test(token(part)) ||
      (part.name === 'Parens' && /^\(\s*(?:SELECT|WITH)\b/i.test(token(part))))) continue;
    const from = parts.findIndex((part) => /^FROM$/i.test(token(part)));
    const endOfFrom = parts.findIndex((part, index) => index > from && /^(WHERE|GROUP|ORDER|HAVING|LIMIT|QUALIFY|WINDOW|OFFSET|FETCH|FOR)$/i.test(token(part)));
    if (parts.slice(from + 1, endOfFrom < 0 ? undefined : endOfFrom).some((part) => token(part) === ',')) continue;
    const available = references.map((relation) => ({ ...relation, columns: grounding.columns(relation.object) }));
    const aliases = parts.flatMap((part, index) => /^AS$/i.test(token(parts[index - 1])) && isIdentifier(part)
      ? [unquote(token(part), driver)] : []);
    for (const [index, node] of parts.entries()) {
      if (references.some(({ from, to }) => node.from >= from && node.to <= to)) continue;
      if (node.name === 'CompositeIdentifier') {
        const fields = [...node.getChildren('Identifier'), ...node.getChildren('QuotedIdentifier')].sort((a, b) => a.from - b.from);
        if (fields.length !== 2 || parts[index + 1]?.name === 'Parens') continue;
        const column = unquote(token(fields.at(-1)), driver);
        const qualifier = unquote(token(fields.at(-2)), driver);
        const matches = available.filter(({ alias, object }) => equal(alias ?? object.name, qualifier));
        if (matches.length !== 1 || !matches[0].columns || matches[0].columns.some((item) => equal(item, column))) continue;
        issues.add('Unknown column ' + token(node) + ' in ' + describePath(matches[0].object) + '.');
      } else if (available.length === 1 && available[0].columns && isIdentifier(node) && parts[index + 1]?.name !== 'Parens' &&
        /^(SELECT|DISTINCT|BY)$/i.test(token(parts[index - 1]))) {
        const column = unquote(token(node), driver);
        if (![...available[0].columns, ...aliases].some((item) => equal(item, column))) {
          issues.add('Unknown column ' + token(node) + ' in ' + describePath(available[0].object) + '.');
        }
      }
    }
    if (originalGroupedStatements && !originalGroupedStatements.has(sqlTreeTokens(parsed))) {
      for (const issue of groupingIssues(parts, from, token, available, driver, grounding, equal)) issues.add(issue);
    }
  }
  return [...issues];
}

function sqlTokens(text: string, driver: DriverId): string {
  return sqlTreeTokens(parseSql(text, driver));
}

function sqlTreeTokens({ state, tree }: ReturnType<typeof parseSql>): string {
  const tokens: string[] = [];
  tree.iterate({ enter(node) {
    if (node.name.endsWith('Comment')) return false;
    if (!node.node.firstChild && !node.type.isError) {
      const value = state.sliceDoc(node.from, node.to);
      tokens.push(node.name === 'Keyword' ? value.toUpperCase() : value);
    }
  } });
  return JSON.stringify(tokens);
}

export async function askGroundedSql(input: LocalAiRequest, grounding: GroundedSchema,
  ask: (input: LocalAiRequest) => Promise<string | null>,
): Promise<string | null> {
  let feedback: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await ask(feedback ? { ...input, validationFeedback: feedback } : input);
    if (answer === null) return null;
    const code = input.mode === 'discuss'
      ? Array.from(answer.matchAll(/^[ \t]*```[^`\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm), (block) => block[1]).join('\n;\n')
      : answer;
    const issues = sqlIssues(code, input, grounding);
    if (input.mode === 'edit' && input.repair) {
      const original = splitStatements(input.sql, input.driver).map(({ sql }) => sql);
      const proposed = splitStatements(answer, input.driver).map(({ sql }) => sql);
      if (proposed.length !== original.length) issues.push('Return exactly one replacement for the failed statement.');
      if (original.length === proposed.length &&
        original.every((statement, index) => sqlTokens(statement, input.driver) === sqlTokens(proposed[index], input.driver))) {
        issues.push('The proposal repeats the failed SQL.');
      }
    }
    if (!issues.length) return answer;
    feedback = issues.slice(0, 6).join(' ').slice(0, 1000);
  }
  throw new Error('AI could not produce a SQL proposal that passed validation. ' + feedback);
}
