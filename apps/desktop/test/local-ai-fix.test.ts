import { describe, expect, it } from 'vitest';
import type { DriverId } from '@earthql/core';
import { mysqlDriver } from '@earthql/driver-mysql';
import { localAiMessages } from '../src/main/local-ai-prompt';
import { AI_INPUT_LIMIT } from '../src/shared/local-ai';
import { sqlFixPrompt, sqlRepairRange } from '../src/renderer/src/local-ai-fix';

describe('fix SQL error prompt', () => {
  it.each<DriverId>(['postgres', 'mysql', 'mssql', 'databricks'])('passes %s query and permission errors to the local model', (driver) => {
    for (const error of [
      { category: 'unknown' as const, message: 'Unknown column', code: 'COLUMN_NOT_FOUND' },
      { category: 'permission' as const, message: 'Permission denied', code: 'ACCESS_DENIED' },
      { category: 'unsupported' as const, message: 'Feature not supported' },
    ]) {
      const sql = 'SELECT missing FROM orders';
      const prompt = sqlFixPrompt(error);
      const messages = localAiMessages({ mode: 'edit', driver, sql, prompt, schema: '', repair: true });
      expect(messages.at(-1)?.content).toContain(error.message);
      expect(messages.at(-1)?.content).toContain(sql);
    }
  });

  it('includes error details', () => {
    const prompt = sqlFixPrompt({ category: 'unknown', message: 'Unknown column', code: '42703', hint: 'Check the column name' });
    expect(prompt).toContain('Unknown column');
    expect(prompt).toContain('42703');
    expect(prompt).toContain('Check the column name');
    expect(prompt).toContain('diagnostic data');
  });

  it('limits oversized error details and marks truncation', () => {
    const prompt = sqlFixPrompt({ category: 'unknown', message: 'e'.repeat(5000) });
    expect(prompt.length).toBeLessThanOrEqual(AI_INPUT_LIMIT);
    expect(prompt.endsWith('…')).toBe(true);
  });

  it.each<DriverId>(['postgres', 'mysql', 'mssql', 'databricks'])('returns only the failed statement range in %s', (driver) => {
    const first = 'SELECT 1;\n';
    const source = driver === 'mssql' ? 'SELECT 2\nGO\nSELECT missing;' : 'SELECT 2;\nSELECT missing;';
    const editorSql = first + source + '\nSELECT 3;';
    const range = sqlRepairRange(source, first.length, driver, 1);
    expect(range && editorSql.slice(range.start, range.end)).toBe('SELECT missing');
    expect(range && editorSql.slice(range.end)).toBe(';\nSELECT 3;');
    expect(sqlRepairRange(source, first.length, driver)).toBeUndefined();
  });

  it('describes a MySQL unknown column separately from a missing table', () => {
    const connection = mysqlDriver.connect({
      id: 'test', name: 'test', driver: 'mysql', host: 'localhost', port: 3306, user: 'test',
      database: 'demand', tls: { mode: 'disable' }, env: { name: 'Local', color: '#888' }, createdAt: 0, updatedAt: 0,
    }, {});
    const missingColumn = connection.classifyError({ errno: 1054, code: 'ER_BAD_FIELD_ERROR', sqlMessage: "Unknown column 'customer_code'" });
    const missingTable = connection.classifyError({ errno: 1146, code: 'ER_NO_SUCH_TABLE', sqlMessage: "Table doesn't exist" });
    expect(missingColumn.code).toBe('ER_BAD_FIELD_ERROR (1054)');
    expect(missingColumn.hint).toContain('named column');
    expect(missingTable.hint).not.toBe(missingColumn.hint);
  });
});
