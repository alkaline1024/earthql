export const COLUMN_SUGGESTIONS_KEY = 'earthql.columnSuggestions';
export const DEFAULT_DISTINCT_SUGGESTIONS = 5000;

export interface ColumnSuggestions {
  column: string;
  values: string[];
}

export function suggestionColumnKey(column: string): string {
  return column.toLowerCase();
}

export function parseColumnSuggestions(raw: string | null): ColumnSuggestions[] {
  if (raw === null) return [];
  const records: unknown = JSON.parse(raw);
  if (!Array.isArray(records)) throw new Error('Invalid column suggestions.');
  const columns = new Set<string>();
  return records.map((record: unknown) => {
    if (!record || typeof record !== 'object') throw new Error('Invalid column suggestions.');
    const { column, values } = record as Partial<ColumnSuggestions>;
    if (typeof column !== 'string' || !column.trim() || !Array.isArray(values) ||
        !values.every((value) => typeof value === 'string')) throw new Error('Invalid column suggestions.');
    const key = suggestionColumnKey(column);
    if (columns.has(key)) throw new Error('Duplicate column suggestions.');
    columns.add(key);
    return { column, values: [...new Set(values)] };
  });
}

export function suggestionsFor(records: readonly ColumnSuggestions[], column: string): readonly string[] {
  const key = suggestionColumnKey(column);
  return records.find((record) => suggestionColumnKey(record.column) === key)?.values ?? [];
}
