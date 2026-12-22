import { create } from 'zustand';
import { COLUMN_SUGGESTIONS_KEY, parseColumnSuggestions, suggestionColumnKey, type ColumnSuggestions } from '../../shared/column-suggestions';

function read(): ColumnSuggestions[] {
  return parseColumnSuggestions(localStorage.getItem(COLUMN_SUGGESTIONS_KEY));
}

export const useColumnSuggestions = create<{ records: ColumnSuggestions[] }>(() => {
  try { return { records: read() }; } catch { return { records: [] }; }
});

export function reloadColumnSuggestions() {
  useColumnSuggestions.setState({ records: read() });
}

/** Read the latest local preferences so edits in another tab are preserved. */
export function saveColumnSuggestions(previousColumn: string | undefined, record?: ColumnSuggestions) {
  const records = read();
  const previous = previousColumn === undefined ? undefined : suggestionColumnKey(previousColumn);
  const next = records.filter(({ column }) => suggestionColumnKey(column) !== previous);
  if (record) {
    if (next.some(({ column }) => suggestionColumnKey(column) === suggestionColumnKey(record.column))) {
      throw new Error('Suggestions for this column already exist.');
    }
    next.push(record);
  }
  const validated = parseColumnSuggestions(JSON.stringify(next));
  localStorage.setItem(COLUMN_SUGGESTIONS_KEY, JSON.stringify(validated));
  useColumnSuggestions.setState({ records: validated });
}

/** Add a value from a grid cell, preserving the existing spelling of the column name. */
export function addColumnSuggestion(column: string, value: string): boolean {
  const key = suggestionColumnKey(column);
  const current = read().find((record) => suggestionColumnKey(record.column) === key);
  if (current?.values.includes(value)) return false;
  saveColumnSuggestions(current?.column, { column: current?.column ?? column, values: [...(current?.values ?? []), value] });
  return true;
}
