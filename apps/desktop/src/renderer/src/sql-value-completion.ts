import { pickedCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { DriverId } from '@earthql/core';
import { suggestionsFor, type ColumnSuggestions } from '../../shared/column-suggestions';

// Match a column on the left of a comparison, including quoted names, aliases and IN lists.
const identifier = String.raw`(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:""|[^"])+"|` + '`(?:``|[^`])+`' + String.raw`|\[(?:\]\]|[^\]])+\])`;
const quotedValue = String.raw`(?:[eEnN]?'(?:''|\\[\s\S]|[^'\\])*')`;
const previousValue = String.raw`(?:${quotedValue}|[\p{L}\p{N}_$.+-]+)`;
const comparison = String.raw`(?:[<>!=]=?|<>|(?:NOT\s+)?LIKE\b)`;
const valuePosition = new RegExp(
  String.raw`(?<![\p{L}\p{N}_$])(?:${identifier}\s*\.\s*)*(${identifier})\s*(?:${comparison}\s*|(?:NOT\s+)?IN\s*\(\s*(?:${previousValue}\s*,\s*)*)(?:(?:[eEnN]?'((?:''|\\[\s\S]|[^'\\])*))|([\p{L}\p{N}_$.+-]*))$`,
  'iu',
);

function unquoteIdentifier(name: string): string {
  if (name.startsWith('[')) return name.slice(1, -1).replaceAll(']]', ']');
  if (name.startsWith('"') || name.startsWith('`')) return name.slice(1, -1).replaceAll(name[0] + name[0], name[0]);
  return name;
}

/** Keep the literal escaping consistent with the four database dialects. */
export function suggestionSqlLiteral(value: string, driver: DriverId): string {
  if (driver === 'databricks') return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  const escaped = value.replaceAll("'", "''");
  if (driver === 'mysql') return `'${escaped.replaceAll('\\', '\\\\').replaceAll('\0', '\\0')}'`;
  if (driver === 'postgres' && value.includes('\\')) return `E'${escaped.replaceAll('\\', '\\\\')}'`;
  return `${driver === 'mssql' ? 'N' : ''}'${escaped}'`;
}

export function completeQueryValues(completion: CompletionContext, driver: DriverId, records: readonly ColumnSuggestions[]): CompletionResult | null {
  if (!records.length) return null;
  const { state, pos } = completion;
  const start = Math.max(0, pos - 4096);
  const prefix = state.sliceDoc(start, pos);
  const match = valuePosition.exec(prefix);
  if (!match) return null;
  const tree = syntaxTree(state);
  const lhs = tree.resolveInner(start + match.index, 1);
  const token = tree.resolveInner(pos, -1);
  if (/String|Comment/.test(lhs.name) || /Comment/.test(token.name)) return null;
  const column = unquoteIdentifier(match[1]);
  const values = suggestionsFor(records, column);
  if (!values.length) return null;
  const quoted = match[2] !== undefined;
  const partial = match[2] ?? match[3];
  const from = pos - partial.length;
  let replaceFrom = from;
  if (quoted) {
    replaceFrom--;
    if (/[eEnN]/.test(state.sliceDoc(replaceFrom - 1, replaceFrom))) replaceFrom--;
  }
  // Replace a closing quote (including the automatically inserted one) or the rest of an existing literal.
  const hasClosingQuote = token.to > pos && state.sliceDoc(token.to - 1, token.to) === "'";
  const replaceTo = quoted && /String/.test(token.name) && hasClosingQuote ? token.to : pos;
  return {
    from,
    options: values.map((value) => ({
      label: value || "'' (empty string)",
      type: 'constant',
      detail: column,
      boost: 99,
      apply(view, item, _from, to) {
        const literal = suggestionSqlLiteral(value, driver);
        const end = Math.max(to, replaceTo);
        view.dispatch({ changes: { from: replaceFrom, to: end, insert: literal }, selection: { anchor: replaceFrom + literal.length }, annotations: pickedCompletion.of(item) });
      },
    })),
  };
}
