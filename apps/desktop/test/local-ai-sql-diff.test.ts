import { describe, expect, it } from 'vitest';
import { history, undo } from '@codemirror/commands';
import { EditorState, type Transaction } from '@codemirror/state';
import { aiSqlEditTransaction, canApplyAiSql, sqlDiff } from '../src/renderer/src/local-ai-sql-diff';

describe('SQL proposal diff', () => {
  it('only applies when the SQL and connection context still match the snapshot', () => {
    expect(canApplyAiSql('SELECT 1', 'SELECT 1', 'db1', 'db1')).toBe(true);
    expect(canApplyAiSql('SELECT 1', 'SELECT 2', 'db1', 'db1')).toBe(false);
    expect(canApplyAiSql('SELECT 1', 'SELECT 1', 'db1', 'db2')).toBe(false);
  });
  it('applies the proposal as a separate undoable editor change', () => {
    let state = EditorState.create({ doc: 'SELECT 1', extensions: [history()] });
    state = state.update({ changes: { from: 8, insert: ';' }, userEvent: 'input.type' }).state;
    state = state.update(aiSqlEditTransaction(state, 'SELECT 2;')).state;
    const target = { get state() { return state; }, dispatch(transaction: Transaction) { state = transaction.state; } };
    expect(undo(target)).toBe(true);
    expect(state.doc.toString()).toBe('SELECT 1;');
    expect(undo(target)).toBe(true);
    expect(state.doc.toString()).toBe('SELECT 1');
  });
  it('shows unchanged, removed and added lines in order', () => {
    expect(sqlDiff('SELECT id\nFROM orders\nORDER BY id', 'SELECT id\nFROM orders\nWHERE paid = true')).toEqual([
      { kind: 'same', text: 'SELECT id' },
      { kind: 'same', text: 'FROM orders' },
      { kind: 'removed', text: 'ORDER BY id' },
      { kind: 'added', text: 'WHERE paid = true' },
    ]);
  });
  it('shows all generated SQL for an empty tab', () => {
    expect(sqlDiff('', 'SELECT 1;')).toEqual([{ kind: 'added', text: 'SELECT 1;' }]);
  });
  it('keeps large diffs bounded while preserving both versions', () => {
    const before = Array.from({ length: 500 }, (_, i) => `old ${i}`).join('\n');
    const after = Array.from({ length: 500 }, (_, i) => `new ${i}`).join('\n');
    const diff = sqlDiff(before, after);
    expect(diff.filter((line) => line.kind === 'removed').map((line) => line.text).join('\n')).toBe(before);
    expect(diff.filter((line) => line.kind === 'added').map((line) => line.text).join('\n')).toBe(after);
  });
});
