import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { DriverId } from '@earthql/core';
import { localAiAnswer, localAiMessages } from '../src/main/local-ai-prompt';
import { LocalAi } from '../src/main/local-ai';
import { AI_SCHEMA_LIMIT, DEFAULT_LOCAL_AI_MODEL, LOCAL_AI_MODELS, localAiSchema, type LocalAiRequest } from '../src/shared/local-ai';

describe('local SQL assistant', () => {
  it.each<[DriverId, string]>([
    ['postgres', 'PostgreSQL'], ['mysql', 'MySQL'], ['mssql', 'Microsoft SQL Server'], ['databricks', 'Databricks SQL'],
  ])('proposes edits for %s without losing the source SQL', (driver, dialect) => {
    const request = { mode: 'edit', driver, prompt: 'filter paid orders', schema: 'orders(id)', sql: 'SELECT id FROM orders;' } satisfies LocalAiRequest;
    const messages = localAiMessages(request);
    expect(messages[0].content).toContain(dialect);
    expect(messages[1].content).toContain(request.sql);
    expect(messages[1].content).toContain(request.prompt);
    expect(localAiAnswer(request, '```sql\nSELECT id FROM orders WHERE paid = 1;\n```')).toBe('SELECT id FROM orders WHERE paid = 1;');
    expect(localAiAnswer(request, 'UPDATE orders SET paid = 1;')).toBe('UPDATE orders SET paid = 1;');
    expect(() => localAiAnswer(request, 'Here is your query:')).toThrow('recognizable SQL');
    expect(() => localAiMessages({ ...request, sql: 'x'.repeat(3501) })).toThrow('3,500');
    expect(() => localAiMessages({ ...request, prompt: '' })).toThrow('Enter a request');
    expect(localAiMessages({ ...request, sql: '' })[1].content).toContain('(empty)');
  });
  it('generates a short title in the request language and validates input and output', () => {
    const request = { mode: 'title', driver: 'postgres', prompt: 'สรุปยอดขายรายเดือน' } satisfies LocalAiRequest;
    expect(localAiMessages(request)[0].content).toContain('same language');
    expect(localAiMessages(request)[1].content).toBe(request.prompt);
    expect(localAiAnswer(request, '“ยอดขายรายเดือน”\nextra')).toBe('ยอดขายรายเดือน');
    expect(localAiAnswer(request, 'x'.repeat(100))).toHaveLength(72);
    expect(() => localAiAnswer(request, '""')).toThrow('empty conversation title');
    expect(() => localAiMessages({ ...request, prompt: '' })).toThrow('Enter a request');
    expect(() => localAiMessages({ ...request, prompt: 'x'.repeat(3501) })).toThrow('Enter a request');
  });
  it.each<[DriverId, string, string, string]>([
    ['postgres', 'PostgreSQL', 'public', 'SELECT * FROM public.orders LIMIT 5;'],
    ['mysql', 'MySQL', 'sales', 'SELECT * FROM sales.orders LIMIT 5;'],
    ['databricks', 'Databricks SQL', 'sales', 'SELECT * FROM analytics.sales.orders LIMIT 5;'],
    ['mssql', 'Microsoft SQL Server', 'dbo', 'SELECT TOP (5) * FROM dbo.orders;'],
  ])('drafts in the %s dialect and accepts its read query', (driver, dialect, namespace, sql) => {
    const prompt = 'ขอ 5 รายการจากตาราง orders';
    const schema = localAiSchema({ namespaces: { [namespace]: { orders: ['id'] } }, truncated: false },
      { catalog: 'analytics' }, driver, prompt);
    const request: LocalAiRequest = { mode: 'draft', driver, schema, prompt };
    const messages = localAiMessages(request);
    expect(messages[0].content).toContain(dialect);
    if (driver === 'mssql') expect(messages[0].content).toContain('Use TOP (n)');
    expect(messages[1].content).toContain(prompt);
    expect(messages[1].content).toContain(driver === 'databricks'
      ? '["analytics","sales","orders"]' : JSON.stringify([namespace, 'orders']));
    expect(localAiAnswer(request, '```sql\n' + sql + '\n```')).toBe(sql);
    for (const invalid of ['INSERT INTO orders (id) VALUES (1)', 'UPDATE orders SET id = 1',
      'DELETE FROM orders', 'SELECT 1; SELECT 2;', 'WITH x AS (SELECT 1) DELETE FROM orders',
      'WITH x AS (SELECT 1 AS id) SELECT id INTO other FROM x', 'SELECT * FROM orders FOR UPDATE']) {
      expect(() => localAiAnswer(request, invalid)).toThrow('single read query');
    }
  });

  it('sends recent complete turns in order before a draft follow-up', () => {
    const messages = localAiMessages({
      mode: 'draft', driver: 'postgres', prompt: 'เพิ่มเงื่อนไขเฉพาะสถานะ paid', schema: '',
      history: [
        { user: 'รายการเก่า', assistant: 'x'.repeat(4000) },
        { user: 'ขอรายการออเดอร์', assistant: 'SELECT id, status FROM orders;' },
        { user: 'เรียงตาม id ล่าสุด', assistant: 'SELECT id, status FROM orders ORDER BY id DESC;' },
      ],
    });
    expect(messages.slice(1, -1)).toEqual([
      { role: 'user', content: 'ขอรายการออเดอร์' },
      { role: 'assistant', content: 'SELECT id, status FROM orders;' },
      { role: 'user', content: 'เรียงตาม id ล่าสุด' },
      { role: 'assistant', content: 'SELECT id, status FROM orders ORDER BY id DESC;' },
    ]);
    expect(messages.at(-1)?.content).toContain('เพิ่มเงื่อนไขเฉพาะสถานะ paid');
  });

  it('answers discussion follow-ups with text and keeps earlier SQL in context', () => {
    const input = {
      mode: 'discuss', driver: 'mysql', prompt: 'ทำไมถึงได้เลข 42', schema: '',
      history: [{ user: 'Explain this SQL:\nSELECT 42;', assistant: 'It returns the constant 42.' }],
    } satisfies LocalAiRequest;
    expect(localAiMessages(input)[1].content).toContain('SELECT 42;');
    expect(localAiAnswer(input, 'เพราะ SELECT คืนค่าคงที่ 42')).toBe('เพราะ SELECT คืนค่าคงที่ 42');
  });

  it('prioritizes matching tables and caps schema size', () => {
    const tables = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['table_' + i, ['long_column_'.repeat(30)]]));
    const schema = localAiSchema(
      { namespaces: { first: tables, sales: { sales_orders: ['customer_id'] } }, defaultNamespace: 'first', truncated: true },
      {}, 'postgres', 'show orders',
    );
    expect(schema.startsWith('{"name":["sales","sales_orders"]')).toBe(true);
    expect(schema.length).toBeLessThanOrEqual(AI_SCHEMA_LIMIT);
  });

  it('explains selected SQL as text and rejects empty or oversized selections', () => {
    const input = { mode: 'explain', driver: 'mysql', sql: 'SELECT 42;' } as const;
    expect(localAiMessages(input)[1].content).toBe('SELECT 42;');
    expect(localAiAnswer(input, 'Returns the number 42.')).toBe('Returns the number 42.');
    expect(() => localAiMessages({ ...input, sql: '' })).toThrow('Select SQL');
    expect(() => localAiMessages({ ...input, sql: 'a'.repeat(3501) })).toThrow('Select SQL');
  });
});

describe('local model selection', () => {
  it('tracks and cancels concurrent downloads independently of the selected model', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'earthql-model-downloads-'));
    const local = new LocalAi(process.execPath, directory, true);
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    let fetches = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
      fetches++;
      if (fetches === 2) resolveStarted();
    }));
    try {
      const first = local.download(DEFAULT_LOCAL_AI_MODEL);
      const second = local.download('qwen3-4b');
      await started;
      expect(local.status().downloads).toEqual({ [DEFAULT_LOCAL_AI_MODEL]: 0, 'qwen3-4b': 0 });
      await expect(local.deleteModel(DEFAULT_LOCAL_AI_MODEL)).rejects.toThrow('Cancel this model download');

      local.select('qwen3-4b');
      expect(local.status().modelId).toBe('qwen3-4b');
      local.cancelDownload(DEFAULT_LOCAL_AI_MODEL);
      await first;
      expect(local.status().downloads).toEqual({ 'qwen3-4b': 0 });
      local.cancelDownload('qwen3-4b');
      await second;
      expect(local.status().downloads).toEqual({});
    } finally {
      fetchMock.mockRestore();
      local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('preserves the existing model, persists the selection, and checks each download independently', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'earthql-model-selection-'));
    const alternative = 'qwen3-4b';
    const modelPath = join(directory, LOCAL_AI_MODELS[DEFAULT_LOCAL_AI_MODEL].file);
    try {
      await writeFile(modelPath, '');
      await truncate(modelPath, LOCAL_AI_MODELS[DEFAULT_LOCAL_AI_MODEL].bytes);
      const local = new LocalAi(process.execPath, directory, true);
      expect(local.status()).toMatchObject({ modelId: DEFAULT_LOCAL_AI_MODEL, downloadedModels: [DEFAULT_LOCAL_AI_MODEL], downloads: {}, phase: 'ready' });

      local.select(alternative);
      expect(local.status()).toMatchObject({ modelId: alternative, downloadedModels: [DEFAULT_LOCAL_AI_MODEL], downloads: {}, phase: 'missing' });
      expect(new LocalAi(process.execPath, directory, true).status()).toEqual(local.status());
      await expect(local.download(DEFAULT_LOCAL_AI_MODEL)).resolves.toBeUndefined();
      await expect(local.ask('draft', DEFAULT_LOCAL_AI_MODEL, {
        mode: 'draft', driver: 'postgres', prompt: 'ขอรายการล่าสุด', schema: '',
      })).rejects.toThrow('selected model changed');

      const alternativePath = join(directory, LOCAL_AI_MODELS[alternative].file);
      await writeFile(alternativePath, 'truncated');
      expect(local.status().phase).toBe('missing');
      await truncate(alternativePath, LOCAL_AI_MODELS[alternative].bytes);
      expect(local.status().phase).toBe('ready');

      const pending = local.ask('explain', alternative, { mode: 'explain', driver: 'postgres', sql: 'SELECT 1;' });
      expect(() => local.select(DEFAULT_LOCAL_AI_MODEL)).toThrow('before switching models');
      await expect(local.deleteModel(alternative)).rejects.toThrow('before deleting a model');
      local.cancel('explain');
      await expect(pending).resolves.toBeNull();
      local.select(DEFAULT_LOCAL_AI_MODEL);
      expect(local.status()).toMatchObject({ modelId: DEFAULT_LOCAL_AI_MODEL, downloadedModels: [DEFAULT_LOCAL_AI_MODEL, alternative], downloads: {}, phase: 'ready' });
      const afterDelete = await local.deleteModel(alternative);
      expect(afterDelete).toMatchObject({ modelId: DEFAULT_LOCAL_AI_MODEL, downloadedModels: [DEFAULT_LOCAL_AI_MODEL], downloads: {}, phase: 'ready' });
      await expect(local.deleteModel('invalid' as LocalAiModelId)).rejects.toThrow('Unknown Local AI model');

      await writeFile(join(directory, 'selected-model'), 'unknown-model');
      expect(new LocalAi(process.execPath, directory, true).status().modelId).toBe(DEFAULT_LOCAL_AI_MODEL);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
