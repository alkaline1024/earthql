import type { CompletionSchema, DriverId, ExecContext } from '@earthql/core';

export const LOCAL_AI_MODELS = {
  'qwen2.5-coder-1.5b': {
    name: 'Qwen2.5-Coder 1.5B',
    description: {
      en: 'Fast for simple English SELECTs and small edits on lower-memory Macs.',
      th: 'เหมาะกับ SELECT พื้นฐานจากคำสั่งภาษาอังกฤษและการแก้ SQL เล็กน้อยบน Mac ที่มีหน่วยความจำจำกัด',
    },
    recommendedMemoryGiB: 8,
    file: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf',
    bytes: 1117320768,
  },
  'qwen3-4b': {
    name: 'Qwen3 4B',
    description: {
      en: 'Everyday Thai and English chat, SQL drafts, and schema questions.',
      th: 'เหมาะกับแชทภาษาไทยและอังกฤษ ร่าง SQL และถามเรื่องโครงสร้างตาราง',
    },
    recommendedMemoryGiB: 8,
    file: 'Qwen3-4B-Q4_K_M.gguf',
    bytes: 2497280256,
  },
  'gemma-4-e4b': {
    name: 'Gemma 4 E4B',
    description: {
      en: 'For short Thai or English SQL requests and targeted edits.',
      th: 'เหมาะกับคำสั่ง SQL สั้น ๆ ภาษาไทยหรืออังกฤษ และการแก้ query เฉพาะจุด',
    },
    recommendedMemoryGiB: 16,
    file: 'gemma-4-E4B_q4_0-it.gguf',
    bytes: 5154941280,
  },
  'gemma-4-12b': {
    name: 'Gemma 4 12B',
    description: {
      en: 'For involved joins, aggregation, and edits that must preserve several conditions.',
      th: 'เหมาะกับ JOIN หลายตาราง การจัดกลุ่ม และการแก้ SQL ที่ต้องเก็บเงื่อนไขเดิมหลายข้อ',
    },
    recommendedMemoryGiB: 16,
    multitaskingMemoryGiB: 24,
    file: 'gemma-4-12b-it-qat-q4_0.gguf',
    bytes: 6975879296,
  },
  'ministral-3-8b': {
    name: 'Ministral 3 8B Instruct',
    description: {
      en: 'An option for English SQL drafting and edits with explicit instructions.',
      th: 'เหมาะกับร่างและแก้ SQL ตามคำสั่งภาษาอังกฤษที่ระบุเงื่อนไขชัดเจน',
    },
    recommendedMemoryGiB: 16,
    file: 'Ministral-3-8B-Instruct-2512-Q4_K_M.gguf',
    bytes: 5198911904,
  },
};
export type LocalAiModelId = keyof typeof LOCAL_AI_MODELS;
export const DEFAULT_LOCAL_AI_MODEL: LocalAiModelId = 'qwen2.5-coder-1.5b';

export function isLocalAiModelId(value: unknown): value is LocalAiModelId {
  return typeof value === 'string' && Object.hasOwn(LOCAL_AI_MODELS, value);
}

export type LocalAiLanguage = 'auto' | 'th' | 'en';

export function isLocalAiLanguage(value: unknown): value is LocalAiLanguage {
  return value === 'auto' || value === 'th' || value === 'en';
}

export function aiUnquotedProse(text: string): string {
  return text.replace(/`[^`\n]*`|(?<![\p{L}\p{N}_])'(?:[^'\n]|'')*'(?![\p{L}\p{N}_])|"(?:""|[^"\n])*"/gu, '');
}

export const AI_INPUT_LIMIT = 3500;
export const AI_SCHEMA_LIMIT = 4400;
export const AI_ATTACHMENT_LIMIT = 3500;

export type LocalAiStatus = {
  modelId: LocalAiModelId;
  downloadedModels: LocalAiModelId[];
  downloads: Partial<Record<LocalAiModelId, number>>;
  memoryBytes?: number;
} & (
  | { phase: 'unavailable'; message: string }
  | { phase: 'missing' | 'ready' | 'loading' | 'answering' }
);

export const AI_RECENT_TURNS = 4;

export interface LocalAiTurn {
  user: string;
  assistant: string;
}

export type LocalAiRequest = { driver: DriverId; history?: LocalAiTurn[]; attachment?: string; validationFeedback?: string; responseLanguage?: LocalAiLanguage } & (
  | { mode: 'draft' | 'discuss'; prompt: string; schema: string }
  | { mode: 'edit'; prompt: string; schema: string; sql: string; repair?: boolean }
  | { mode: 'explain'; sql: string }
  | { mode: 'title'; prompt: string }
);

export function localAiTableName(driver: DriverId, context: ExecContext, namespace: string, table: string): string[] {
  return driver === 'databricks' && context.catalog ? [context.catalog, namespace, table] : [namespace, table];
}

export function rankLocalAiTables(schema: CompletionSchema | null, context: ExecContext, driver: DriverId, prompt: string) {
  const terms = new Set(prompt.toLowerCase().match(/[a-z0-9]+/g));
  const identifiers = new Set(prompt.toLowerCase().match(/[a-z0-9_]+/g));
  const preferred = driver === 'mysql' ? context.database ?? schema?.defaultNamespace : context.schema ?? schema?.defaultNamespace;
  return Object.entries(schema?.namespaces ?? {}).flatMap(([namespace, objects]) =>
    Object.entries(objects).map(([table, columns]) => {
      const name = table.toLowerCase();
      const tableTerms = new Set(name.split(/[^a-z0-9]+/).filter((part) => part.length > 1));
      const matches = [...tableTerms].filter((part) => terms.has(part)).length;
      const score = Number(identifiers.has(name)) * 30 + matches * 5 +
        Number(columns.some((column) => identifiers.has(column.toLowerCase()))) * 2;
      return { namespace, table, columns, score, preferred: namespace === preferred };
    }),
  ).sort((a, b) => b.score - a.score || Number(b.preferred) - Number(a.preferred));
}

export function localAiSchema(schema: CompletionSchema | null, ctx: ExecContext, driver: DriverId, prompt: string,
  mentions: ReadonlyArray<{ namespace: string; table: string }> = [], evidence: string[] = [],
): string {
  const namespaces = schema?.namespaces ?? {};
  const explicit = mentions.map(({ namespace, table }) => {
    const objects = Object.hasOwn(namespaces, namespace) ? namespaces[namespace] : {};
    const columns = Object.hasOwn(objects, table) ? objects[table] : [];
    return { name: localAiTableName(driver, ctx, namespace, table), columns };
  });
  const tables = rankLocalAiTables(schema, ctx, driver, prompt)
    .filter(({ namespace, table }) => !mentions.some((mention) => mention.namespace === namespace && mention.table === table))
    .slice(0, 16)
    .map(({ namespace, table, columns }) => ({ name: localAiTableName(driver, ctx, namespace, table), columns: columns.slice(0, 36) }));

  let context = '';
  for (const line of [...evidence, ...explicit.map((table) => JSON.stringify(table)), ...tables.map((table) => JSON.stringify(table))]) {
    if (context.length + line.length + 1 <= AI_SCHEMA_LIMIT) context += line + '\n';
  }
  return context;
}
