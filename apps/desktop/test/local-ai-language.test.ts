import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localAiMessages } from '../src/main/local-ai-prompt';
import { LocalAi } from '../src/main/local-ai';
import { LOCAL_AI_MODELS, type LocalAiRequest } from '../src/shared/local-ai';

describe('Local AI response language', () => {
  it('allows a reply language independent of the question and retains SQL-only output for draft', () => {
    const request = { mode: 'discuss', driver: 'mysql', prompt: 'ขอนับลูกค้า', schema: 'customers(id)' } satisfies LocalAiRequest;
    expect(localAiMessages(request)[0].content).toContain('ตอบคำอธิบายเป็นภาษาไทย');
    const english = localAiMessages({ ...request, responseLanguage: 'en' });
    expect(english[0].content).toContain('Write all explanatory prose in English');
    expect(english[0].content).not.toContain('ตอบคำอธิบายเป็นภาษาไทย');
    expect(english.at(-1)?.content).toContain(request.prompt);
    expect(localAiMessages({ ...request, prompt: 'Count customers', responseLanguage: 'th' })[0].content)
      .toContain('ตอบคำอธิบายเป็นภาษาไทย');
    expect(localAiMessages({ ...request, prompt: "What's the count of orders with status 'เสร็จแล้ว'?" })[0].content)
      .toContain('Write the explanation in English');
    expect(localAiMessages({ mode: 'explain', driver: 'mysql', sql: 'SELECT 1', responseLanguage: 'th' })[0].content)
      .toContain('ตอบคำอธิบายเป็นภาษาไทย');
    expect(localAiMessages({ ...request, mode: 'draft', responseLanguage: 'th' })[0].content).toContain('Return only SQL');
  });

  it.each(['gemma-4-e4b', 'gemma-4-12b', 'ministral-3-8b'] as const)('recognizes %s and verifies its model download', async (id) => {
    const directory = await mkdtemp(join(tmpdir(), 'earthql-model-catalog-'));
    const model = LOCAL_AI_MODELS[id];
    const fetch = vi.fn().mockResolvedValue(new Response('invalid data'));
    vi.stubGlobal('fetch', fetch);
    try {
      const local = new LocalAi(process.execPath, directory, true);
      await expect(local.download(id)).rejects.toThrow('failed verification');
      expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/resolve\/[a-f0-9]{40}\/.+\.gguf\?download=true$/), expect.anything());
      expect(String(fetch.mock.calls[0][0])).toContain(model.file);
      expect(local.status().downloads).toEqual({});
      expect(local.status().memoryBytes).toBeGreaterThan(0);
      expect(model.description.en).toMatch(/[A-Za-z]/);
      expect(model.description.th).toMatch(/\p{Script=Thai}/u);
      await writeFile(join(directory, model.file), '');
      await truncate(join(directory, model.file), model.bytes);
      local.select(id);
      expect(new LocalAi(process.execPath, directory, true).status()).toMatchObject({ modelId: id, downloadedModels: [id], phase: 'ready' });
    } finally {
      vi.unstubAllGlobals();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
