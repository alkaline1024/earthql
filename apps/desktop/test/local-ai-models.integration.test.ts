import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isReadOnlyStatement, splitStatements, type DriverConnection } from '@earthql/core';
import { mysqlDriver } from '@earthql/driver-mysql';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LocalAi } from '../src/main/local-ai';
import { sqlFixPrompt } from '../src/renderer/src/local-ai-fix';
import { askGroundedSql, groundLocalAi } from '../src/renderer/src/local-ai-grounding';
import { aiUnquotedProse, isLocalAiModelId, LOCAL_AI_MODELS, type LocalAiLanguage, type LocalAiRequest } from '../src/shared/local-ai';

vi.mock('../src/renderer/src/api', () => ({ api: {} }));

const requested = process.env.EARTHQL_AI_BENCH_MODELS;
const models = !requested || requested === 'all' ? Object.keys(LOCAL_AI_MODELS) : requested.split(',');
const modelDirectories = [process.env.EARTHQL_AI_BENCH_DIR, join(homedir(), 'Library', 'Application Support', 'EarthQL', 'local-ai')];
const runtimePath = resolve(process.env.EARTHQL_AI_BENCH_RUNTIME ?? 'apps/desktop/build/local-ai/llama-server');
const driver = 'mysql';
const context = { database: 'demand' };
const schema = { truncated: false, namespaces: { demand: {
  conimex_actual: ['id', 'customer_id', 'status'],
  conimex_customer: ['id', 'customer_code'],
} } };
const both = [['CON-A', 2], ['CON-B', 1]];
const completed = [[0, 'CON-C'], [1, 'CON-A'], [1, 'CON-B']];
const base = "SELECT c.customer_code, COUNT(*) AS total FROM conimex_actual a JOIN conimex_customer c ON a.customer_id = c.id WHERE c.customer_code <> 'CON-B' GROUP BY c.customer_code";
const marker = "SELECT 'untouched' AS marker";
const failing = 'SELECT customer_code, COUNT(*) AS total FROM conimex_actual GROUP BY customer_code';

type Trial = {
  id: string;
  mode: 'discuss' | 'draft' | 'edit';
  prompt: string;
  rows: (string | number)[][];
  sql?: string;
  repair?: boolean;
  other?: string;
  descending?: boolean;
  flexibleCustomerKey?: boolean;
  responseLanguage?: LocalAiLanguage;
  expectThai?: boolean;
};

const trials: Trial[] = [
  { id: 'draft-th-short', mode: 'draft', prompt: 'นับ actual ของแต่ละ customer ใน conimex', rows: both, flexibleCustomerKey: true },
  { id: 'draft-en-short', mode: 'draft', prompt: 'How many conimex actuals per customer?', rows: both, flexibleCustomerKey: true },
  { id: 'draft-th-detailed', mode: 'draft', prompt: "แสดงรหัสลูกค้า conimex ทุกคนกับจำนวน actual ที่ status = 'เสร็จแล้ว' รวมคนที่ไม่มีรายการให้ได้ 0 ใช้ customer_id เชื่อมกับ id ของลูกค้า", rows: completed },
  { id: 'draft-en-detailed', mode: 'draft', prompt: "Return every conimex customer code and the count of actuals whose status is 'เสร็จแล้ว', including zero. Join conimex_actual.customer_id to conimex_customer.id.", rows: completed },
  { id: 'chat-th-short', mode: 'discuss', prompt: 'ขอ SQL นับ actual ของแต่ละ customer ใน conimex พร้อมอธิบายสั้น ๆ', rows: both, expectThai: true, flexibleCustomerKey: true },
  { id: 'chat-en-detailed', mode: 'discuss', prompt: "Write runnable MySQL to list every conimex customer code with a count of actuals whose status is exactly 'เสร็จแล้ว', including zero. Explain how the join preserves customers without a match.", rows: completed, expectThai: false },
  { id: 'chat-en-to-th', mode: 'discuss', prompt: 'Show runnable SQL to count actual records per conimex customer and explain it briefly.', rows: both, responseLanguage: 'th', expectThai: true, flexibleCustomerKey: true },
  { id: 'chat-th-to-en', mode: 'discuss', prompt: 'ขอ SQL นับจำนวน actual ของแต่ละ customer ใน conimex พร้อมอธิบายสั้น ๆ', rows: both, responseLanguage: 'en', expectThai: false, flexibleCustomerKey: true },
  { id: 'edit-th-short', mode: 'edit', prompt: 'เพิ่ม c.id แล้วเรียงยอดจากมากไปน้อย เก็บ WHERE เดิม', sql: base, rows: [[1, 2, 'CON-A']], descending: true },
  { id: 'edit-en-detailed', mode: 'edit', prompt: "In the first statement, filter for CON-B only instead of excluding it. Keep the existing join and aggregation. Preserve the second statement.", sql: base + ';\n' + marker, rows: [[1, 'CON-B']], other: marker },
  { id: 'fix-mysql-1054', mode: 'edit', prompt: sqlFixPrompt({ category: 'not_found', code: 'ER_BAD_FIELD_ERROR (1054)', message: "Unknown column 'customer_code' in 'field list'" }), sql: failing, repair: true, rows: both },
];

function canonicalRows(rows: unknown[][]) {
  return rows.map((row) => row.map(String).sort().join('\t')).sort();
}

function countRows(rows: RowDataPacket[]) {
  const customers = new Map([['1', 'CON-A'], ['2', 'CON-B'], ['3', 'CON-C']]);
  return rows.flatMap((row) => {
    const fields = Object.entries(row);
    const count = fields.find(([name]) => /count|total|actual|num|entries/i.test(name) && !/customer/i.test(name));
    const key = fields.find(([, value]) => [...customers.values()].includes(String(value))) ??
      fields.find(([name]) => /(?:^|\.)id$|customer_id/i.test(name));
    if (!count || !key) return [Object.values(row)];
    const customer = customers.get(String(key[1])) ?? String(key[1]);
    if (customer === 'CON-C' && Number(count[1]) === 0) return [];
    return [[customer, count[1]]];
  });
}

describe.skipIf(!requested)('Local AI model benchmark on disposable MySQL', () => {
  let directory: string;
  let server: ChildProcess | undefined;
  let db: Connection | undefined;
  let metadata: DriverConnection | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'earthql-ai-mysql-'));
    const socketPath = join(directory, 'mysql.sock');
    const args = ['--no-defaults', '--datadir=' + join(directory, 'data'), '--log-error=' + join(directory, 'mysql.log')];
    execFileSync('mysqld', [...args, '--initialize-insecure']);
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = (listener.address() as AddressInfo).port;
    await new Promise<void>((done) => listener.close(() => done()));
    server = spawn('mysqld', [...args, '--bind-address=127.0.0.1', '--port=' + port, '--mysqlx=OFF', '--socket=' + socketPath]);
    for (let attempt = 0; attempt < 150 && server.exitCode === null; attempt++) {
      db = await mysql.createConnection({ socketPath, user: 'root' }).catch(() => undefined);
      if (db) break;
      await delay(100);
    }
    if (!db) throw new Error('Disposable MySQL did not start');
    for (const statement of [
      "SET SESSION sql_mode = 'ONLY_FULL_GROUP_BY'",
      'SET SESSION MAX_EXECUTION_TIME = 2000',
      'CREATE DATABASE demand',
      'USE demand',
      'CREATE TABLE conimex_customer (id INT PRIMARY KEY, customer_code VARCHAR(30) NOT NULL)',
      'CREATE TABLE conimex_actual (id INT PRIMARY KEY, customer_id INT NOT NULL, status VARCHAR(30) NOT NULL, FOREIGN KEY (customer_id) REFERENCES conimex_customer(id))',
      "INSERT INTO conimex_customer VALUES (1, 'CON-A'), (2, 'CON-B'), (3, 'CON-C')",
      "INSERT INTO conimex_actual VALUES (10, 1, 'เสร็จแล้ว'), (11, 1, 'รอ'), (12, 2, 'เสร็จแล้ว')",
    ]) await db.query(statement);
    metadata = mysqlDriver.connect({
      id: 'benchmark', name: 'Benchmark', driver, database: context.database, host: '127.0.0.1', port, user: 'root',
      tls: { mode: 'disable' }, env: { name: 'Benchmark', color: '#888' }, createdAt: 0, updatedAt: 0,
    }, {});
  });

  afterAll(async () => {
    await metadata?.close();
    await db?.end();
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it.each(models)('evaluates %s', async (modelId) => {
    if (!isLocalAiModelId(modelId)) throw new Error('Unknown benchmark model: ' + modelId);
    const filename = LOCAL_AI_MODELS[modelId].file;
    const source = modelDirectories.flatMap((path) => path ? [join(path, filename)] : []).find(existsSync);
    if (!source) throw new Error('Model file unavailable for benchmark: ' + filename);
    const weights = await mkdtemp(join(tmpdir(), 'earthql-ai-weights-'));
    const local = new LocalAi(runtimePath, weights, true);
    const scores: { id: string; ms: number; attempts: number; pass: boolean; error?: string }[] = [];
    try {
      await symlink(resolve(source), join(weights, filename));
      local.select(modelId);
      expect(local.status().phase).toBe('ready');
      const filter = process.env.EARTHQL_AI_BENCH_CASES?.split(',');
      const selected = filter ? trials.filter(({ id }) => filter.includes(id)) : trials;
      expect(selected.length).toBeGreaterThan(0);
      for (const trial of selected) {
        const start = Date.now();
        let attempts = 0;
        let answer: string | null = null;
        try {
          const grounding = await groundLocalAi({ ...trial, existingSql: trial.sql, driver, context, schema, tables: [],
            loadStructure: (object) => metadata!.getStructure(object) });
          const baseRequest = { driver, prompt: grounding.prompt, schema: grounding.schema, responseLanguage: trial.responseLanguage };
          const request: LocalAiRequest = trial.mode === 'edit'
            ? { ...baseRequest, mode: 'edit', sql: trial.sql ?? '', repair: trial.repair }
            : { ...baseRequest, mode: trial.mode };
          answer = await askGroundedSql(request, grounding, (next) => {
            attempts += 1;
            return local.ask(trial.id, modelId, next);
          });
          if (!answer) throw new Error('Empty answer');
          let code = answer;
          if (trial.mode === 'discuss') {
            const fence = /^[ \t]*\x60\x60\x60[^\n]*\n([\s\S]*?)^[ \t]*\x60\x60\x60/m.exec(answer);
            if (!fence) throw new Error('No SQL block');
            const explanation = aiUnquotedProse(answer.replace(fence[0], ''));
            expect(/\p{Script=Thai}/u.test(explanation)).toBe(trial.expectThai);
            if (!trial.expectThai) expect(/[A-Za-z]{3}/.test(explanation)).toBe(true);
            code = fence[1];
          }
          const statements = splitStatements(code, driver);
          expect(statements).toHaveLength(trial.other ? 2 : 1);
          if (trial.other) expect(statements[1]?.sql).toBe(trial.other);
          expect(isReadOnlyStatement(statements[0].sql, driver)).toBe(true);
          if (trial.descending) expect(statements[0].sql).toMatch(/ORDER\s+BY[\s\S]+\bDESC\b/i);
          const [rows] = await db!.query<RowDataPacket[]>(statements[0].sql);
          const values = trial.flexibleCustomerKey ? countRows(rows) : rows.map((row) => Object.values(row));
          expect(canonicalRows(values)).toEqual(canonicalRows(trial.rows));
          scores.push({ id: trial.id, ms: Date.now() - start, attempts, pass: true });
        } catch (error) {
          scores.push({ id: trial.id, ms: Date.now() - start, attempts, pass: false, error: String(error).slice(0, 500) });
          console.log('AI_BENCH_FAILURE', modelId, trial.id, JSON.stringify(answer));
        }
      }
      console.log('AI_BENCH_RESULT', JSON.stringify({ modelId, memoryGiB: totalmem() / 2 ** 30, scores }));
      expect(scores.some(({ pass }) => pass), 'The model must complete at least one benchmark case').toBe(true);
    } finally {
      local.close();
      await rm(weights, { recursive: true, force: true });
    }
  }, 720_000);
});
