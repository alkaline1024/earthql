import { describe, expect, it, vi } from 'vitest';
import type { DriverId, ExecContext, ObjectPath, TableStructure } from '@earthql/core';
import { askGroundedSql, groundLocalAi } from '../src/renderer/src/local-ai-grounding';
import type { LocalAiRequest } from '../src/shared/local-ai';

vi.mock('../src/renderer/src/api', () => ({ api: {} }));

const cases: [DriverId, ExecContext, string][] = [
  ['mysql', { database: 'demand' }, 'demand'],
  ['postgres', { database: 'db', schema: 'demand' }, 'demand'],
  ['mssql', { database: 'db', schema: 'demand' }, 'demand'],
  ['databricks', { catalog: 'db', schema: 'demand' }, 'db.demand'],
];
const prompt = 'ดูว่า customer มี actual กี่รายการของแต่ละคนใน conimex';

function fixture(driver: DriverId, context: ExecContext, link: boolean) {
  const actual = { ...context, name: 'conimex_actual' };
  const customer = { ...context, name: 'conimex_customer' };
  const loadStructure = vi.fn(async (object: ObjectPath): Promise<TableStructure> => {
    if (![actual.name, customer.name].includes(object.name)) throw new Error('Permission denied');
    const isActual = object.name === actual.name;
    return { object, kind: 'table', columnsStatus: { state: 'ok' }, indexes: [], indexesStatus: { state: 'empty' },
      columns: ['id', isActual ? 'customer_id' : 'customer_code'].map((name, index) => ({
        name, ordinal: index + 1, type: 'varchar', nullable: false, defaultValue: null, isPrimaryKey: name === 'id', kind: 'text',
      })),
      constraints: isActual && link ? [{ name: 'fk_customer', type: 'FOREIGN KEY', columns: ['customer_id'],
        foreignTarget: { object: customer, columns: ['id'] } }] : [],
      constraintsStatus: link ? { state: 'ok' } : { state: 'unsupported', message: 'Unavailable' },
    };
  });
  return { actual, customer, loadStructure, schema: { truncated: true, namespaces: {
    demand: { conimex_actual: ['id'], conimex_customer: ['id'], unrelated_actual: ['some_id'] },
  } }, driver, context, tables: [] };
}

describe.each(cases)('grounding Local AI for %s', (driver, context, namespace) => {
  const from = namespace + '.conimex_actual';
  const join = namespace + '.conimex_customer';
  const invalid = 'SELECT customer_code, COUNT(*) FROM ' + from + ' GROUP BY customer_code';
  const invalidJoin = 'SELECT c.customer_code, COUNT(*) FROM ' + from + ' a JOIN ' + join + ' c ON a.customer_code = c.customer_code GROUP BY c.customer_code';
  const valid = 'SELECT c.customer_code, COUNT(*) FROM ' + from + ' a JOIN ' + join + ' c ON a.customer_id = c.id GROUP BY c.customer_code';

  it('loads matching tables and includes foreign keys from metadata', async () => {
    const data = fixture(driver, context, true);
    const grounding = await groundLocalAi({ ...data, prompt });
    expect(data.loadStructure).toHaveBeenCalledWith(data.actual);
    expect(data.loadStructure).toHaveBeenCalledWith(data.customer);
    expect(grounding.schema).toContain('"foreignKeys":[{"columns":["customer_id"]');
    expect(grounding.schema).toContain('"targetColumns":["id"]');
    expect(grounding.columns(data.actual)).toEqual(['id', 'customer_id']);
  });

  it('retries Draft and Discuss when a verified column is missing', async () => {
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt });
    for (const mode of ['draft', 'discuss'] as const) {
      const input = { mode, driver, prompt, schema: grounding.schema };
      const block = (statement: string) => mode === 'discuss' ? '\x60\x60\x60vbnet\n' + statement + '\n\x60\x60\x60' : statement;
      for (const rejected of [invalid, invalidJoin]) {
        const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValueOnce(block(rejected)).mockResolvedValueOnce(block(valid));
        await expect(askGroundedSql(input, grounding, ask)).resolves.toBe(block(valid));
        expect(ask.mock.calls[1][0].validationFeedback).toMatch(/Unknown column (a\.)?customer_code/);
      }
    }
  });

  it('reads tables referenced by the failed SQL and rejects an unchanged repair', async () => {
    const data = fixture(driver, context, true);
    const grounding = await groundLocalAi({ ...data, schema: null, prompt: 'Fix error 1054', existingSql: invalid });
    expect(data.loadStructure).toHaveBeenCalledWith(data.actual);
    expect(data.loadStructure).toHaveBeenCalledWith(data.customer);
    const input = { mode: 'edit' as const, driver, prompt, sql: invalid, schema: grounding.schema, repair: true };
    const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValue(invalid.replace('SELECT ', 'select\n '));
    await expect(askGroundedSql(input, grounding, ask)).rejects.toThrow('repeats the failed SQL');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('retries an Edit that adds a column without updating GROUP BY', async () => {
    const prompt = 'เพิ่ม c.id แล้วเรียงจำนวนจากมากไปน้อย เก็บ WHERE เดิมไว้';
    const sql = valid.replace(' GROUP BY', " WHERE c.customer_code <> 'B' GROUP BY");
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt, existingSql: sql });
    const input = { mode: 'edit' as const, driver, prompt, sql, schema: grounding.schema };
    const missing = sql.replace('COUNT(*)', 'c.id, COUNT(*) AS total') + ' ORDER BY total DESC';
    const corrected = missing.replace('GROUP BY c.customer_code', 'GROUP BY c.customer_code, c.id');
    const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValueOnce(missing).mockResolvedValueOnce(corrected);
    await expect(askGroundedSql(input, grounding, ask)).resolves.toBe(corrected);
    expect(ask.mock.calls[1][0].validationFeedback).toContain('Selected column c.id is neither grouped nor aggregated');
    await expect(askGroundedSql(input, grounding, async () => missing)).rejects.toThrow('GROUP BY');
  });

  it('accounts for whether the dialect supports grouping by a primary key', async () => {
    const sql = 'SELECT c.id, COUNT(*) FROM ' + join + ' c GROUP BY c.id';
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt, existingSql: sql });
    const input = { mode: 'edit' as const, driver, prompt, sql, schema: grounding.schema };
    const proposal = sql.replace('c.id, COUNT(*)', 'c.id, c.customer_code, COUNT(*)');
    const corrected = proposal + ', c.customer_code';
    const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValueOnce(proposal).mockResolvedValueOnce(corrected);
    const needsBoth = driver === 'mssql' || driver === 'databricks';
    await expect(askGroundedSql(input, grounding, ask)).resolves.toBe(needsBoth ? corrected : proposal);
    expect(ask).toHaveBeenCalledTimes(needsBoth ? 2 : 1);
  });

  it('allows unchanged grouped statements and complex grouping expressions', async () => {
    const complex = valid.replaceAll('c.customer_code', 'UPPER(c.customer_code)').replace('COUNT(*)', 'c.id, COUNT(*)');
    const untouched = valid.replace('COUNT(*)', 'c.id, COUNT(*)');
    const sql = 'SELECT 1;\n' + untouched;
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt, existingSql: sql });
    const input = { mode: 'edit' as const, driver, prompt, sql, schema: grounding.schema };
    const proposal = 'SELECT 2;\n' + untouched.replace('SELECT ', 'select\n');
    await expect(askGroundedSql(input, grounding, async () => proposal)).resolves.toBe(proposal);
    const updated = complex.replace('c.id, COUNT(*)', 'ABS(c.id), COUNT(*)') + ', ABS(c.id)';
    await expect(askGroundedSql(input, grounding, async () => updated)).resolves.toBe(updated);
  });

  it.skipIf(driver === 'mssql')('resolves grouped aliases and projection ordinals', async () => {
    const sql = valid.replace('SELECT c.customer_code,', 'SELECT c.customer_code AS cust,');
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt, existingSql: sql });
    const input = { mode: 'edit' as const, driver, prompt, sql, schema: grounding.schema };
    const aliased = sql.replace('GROUP BY c.customer_code', 'GROUP BY cust');
    const positional = sql.replace('GROUP BY c.customer_code', 'GROUP BY 1');
    const invalid = aliased.replace('COUNT(*)', 'c.id, COUNT(*)');
    const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValueOnce(invalid).mockResolvedValueOnce(aliased);
    await expect(askGroundedSql(input, grounding, ask)).resolves.toBe(aliased);
    expect(ask.mock.calls[1][0].validationFeedback).toContain('Selected column c.id');
    await expect(askGroundedSql(input, grounding, async () => positional)).resolves.toBe(positional);
  });

  it.runIf(driver === 'mysql')('defers grouping analysis for a single-valued projection in MySQL', async () => {
    const inputSql = valid.replace(' GROUP BY', ' WHERE c.id = 1 GROUP BY');
    const grounding = await groundLocalAi({ ...fixture(driver, context, true), prompt, existingSql: inputSql });
    const input = { mode: 'edit' as const, driver, prompt, sql: inputSql, schema: grounding.schema };
    const proposal = inputSql.replace('COUNT(*)', 'c.id, COUNT(*)');
    const ask = vi.fn<(input: LocalAiRequest) => Promise<string>>().mockResolvedValue(proposal);
    await expect(askGroundedSql(input, grounding, ask)).resolves.toBe(proposal);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('leaves unsupported relations and missing metadata unknown', async () => {
    const data = fixture(driver, context, false);
    const grounding = await groundLocalAi({ ...data, prompt, existingSql: 'SELECT * FROM ' + namespace + '.unavailable' });
    expect(grounding.schema).not.toContain('foreignKeys');
    expect(grounding.columns({ ...context, name: 'unavailable' })).toBeUndefined();
    await expect(askGroundedSql({ mode: 'discuss', driver, prompt, schema: grounding.schema }, grounding,
      async () => 'ทั้งสองตารางใช้คอลัมน์ไหนเชื่อมกันครับ')).resolves.toBe('ทั้งสองตารางใช้คอลัมน์ไหนเชื่อมกันครับ');
  });
});
