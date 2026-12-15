import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, createWriteStream, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_LOCAL_AI_MODEL, isLocalAiModelId, LOCAL_AI_MODELS, type LocalAiModelId, type LocalAiRequest, type LocalAiStatus } from '../shared/local-ai';
import { localAiAnswer, localAiMessages } from './local-ai-prompt';

const MODEL_DOWNLOADS = {
  'qwen2.5-coder-1.5b': {
    revisionUrl: 'https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/2ab9f8f42af02fc212effaef7c4850c885e965f4/',
    checksum: 'cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046',
  },
  'qwen3-4b': {
    revisionUrl: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/a9a60d009fa7ff9606305047c2bf77ac25dbec49/',
    checksum: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
  },
  'gemma-4-e4b': {
    revisionUrl: 'https://huggingface.co/google/gemma-4-E4B-it-qat-q4_0-gguf/resolve/4b4a2c1d584be7264f87aac328a1bc739ce81b6c/',
    checksum: '676c35070db6dbe52f93e9c864ee0fba4eddea94b9c875d9cb10daff453fbaee',
  },
  'gemma-4-12b': {
    revisionUrl: 'https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/resolve/29d097773436b69ff9feafd636ab4cf873786537/',
    checksum: '93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b',
  },
  'ministral-3-8b': {
    revisionUrl: 'https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512-GGUF/resolve/0102285ad796bd99af90f58de616092e5630e970/',
    checksum: '33e7a72cf5e6e2cfc2f2847075acc013d68bba023e35310cef86b5cf8fdca761',
  },
} satisfies Record<LocalAiModelId, { revisionUrl: string; checksum: string }>;

function localRequest(socketPath: string, path: string, signal: AbortSignal, value?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = value === undefined ? undefined : JSON.stringify(value);
    const req = request({
      socketPath,
      path,
      signal,
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('Local model returned HTTP ' + res.statusCode + '.'));
        return;
      }
      let result = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', (chunk: string) => {
        result += chunk;
        if (result.length > 128_000) req.destroy(new Error('The model response was too large.'));
      });
      res.on('end', () => resolve(result));
    });
    req.on('error', reject);
    req.end(body);
  });
}

interface Inference {
  id: string;
  controller: AbortController;
  phase: 'loading' | 'answering';
}

export class LocalAi {
  private readonly preference: string;
  private modelId = DEFAULT_LOCAL_AI_MODEL;
  private readonly transfers = new Map<LocalAiModelId, { controller: AbortController; bytes: number }>();
  private inference?: Inference;
  private runtime?: { child: ChildProcess; socket: string };
  private idle?: NodeJS.Timeout;

  constructor(private readonly binary: string, private readonly directory: string, private readonly supported: boolean) {
    this.preference = join(directory, 'selected-model');
    try {
      const saved = readFileSync(this.preference, 'utf8');
      if (isLocalAiModelId(saved)) this.modelId = saved;
    } catch {
      // First launch or an unreadable preference uses the default.
    }
  }

  select(modelId: LocalAiModelId): void {
    if (!isLocalAiModelId(modelId)) throw new Error('Unknown Local AI model.');
    if (modelId === this.modelId) return;
    if (this.inference) throw new Error('Finish or cancel the current Local AI operation before switching models.');

    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temporary = this.preference + '.' + process.pid + '.tmp';
    writeFileSync(temporary, modelId, { mode: 0o600 });
    renameSync(temporary, this.preference);
    this.stopRuntime();
    this.modelId = modelId;
  }

  status(): LocalAiStatus {
    const modelId = this.modelId;
    const downloadedModels = (Object.keys(LOCAL_AI_MODELS) as LocalAiModelId[]).filter((id) => {
      const model = LOCAL_AI_MODELS[id];
      const file = statSync(join(this.directory, model.file), { throwIfNoEntry: false });
      return file?.isFile() && file.size === model.bytes;
    });
    const downloads: Partial<Record<LocalAiModelId, number>> = {};
    for (const [id, transfer] of this.transfers) downloads[id] = transfer.bytes;
    const info = { modelId, downloadedModels, downloads, memoryBytes: this.supported ? totalmem() : undefined };
    if (!this.supported) return { ...info, phase: 'unavailable', message: 'Local AI requires Apple Silicon and macOS 13.3 or later.' };
    try {
      accessSync(this.binary, constants.X_OK);
    } catch {
      return { ...info, phase: 'unavailable', message: 'The Local AI runtime is missing from this build.' };
    }
    if (this.inference) return { ...info, phase: this.inference.phase };
    return { ...info, phase: downloadedModels.includes(modelId) ? 'ready' : 'missing' };
  }

  async deleteModel(modelId: LocalAiModelId): Promise<LocalAiStatus> {
    if (!isLocalAiModelId(modelId)) throw new Error('Unknown Local AI model.');
    if (this.inference) throw new Error('Finish or cancel the current Local AI operation before deleting a model.');
    if (this.transfers.has(modelId)) throw new Error('Cancel this model download before deleting it.');
    if (modelId === this.modelId) this.stopRuntime();
    await rm(join(this.directory, LOCAL_AI_MODELS[modelId].file), { force: true });
    return this.status();
  }

  async download(modelId: LocalAiModelId): Promise<void> {
    if (!isLocalAiModelId(modelId)) throw new Error('Unknown Local AI model.');
    const status = this.status();
    if (status.phase === 'unavailable') throw new Error(status.message);
    if (status.downloadedModels.includes(modelId)) return;
    if (this.transfers.has(modelId)) throw new Error('This model is already downloading.');

    const model = LOCAL_AI_MODELS[modelId];
    const { revisionUrl, checksum } = MODEL_DOWNLOADS[modelId];
    const controller = new AbortController();
    const transfer = { controller, bytes: 0 };
    this.transfers.set(modelId, transfer);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    let temporary: string | undefined;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      temporary = await mkdtemp(join(this.directory, '.download-'));
      const partial = join(temporary, 'model.gguf');
      const response = await fetch(revisionUrl + model.file + '?download=true', { signal });
      if (!response.ok || !response.body) throw new Error('Model download failed (HTTP ' + response.status + ').');

      const hash = createHash('sha256');
      const progress = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          transfer.bytes += chunk.length;
          if (transfer.bytes > model.bytes) return callback(new Error('The downloaded model is larger than expected.'));
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(response.body, progress, createWriteStream(partial, { mode: 0o600 }), { signal });
      if (transfer.bytes !== model.bytes || hash.digest('hex') !== checksum) {
        throw new Error('The downloaded model failed verification. Try downloading it again.');
      }
      signal.throwIfAborted();
      await rename(partial, join(this.directory, model.file));
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      try {
        if (temporary) await rm(temporary, { recursive: true, force: true });
      } finally {
        this.transfers.delete(modelId);
      }
    }
  }

  cancelDownload(modelId: LocalAiModelId): void {
    this.transfers.get(modelId)?.controller.abort();
  }

  async ask(id: string, modelId: LocalAiModelId, input: LocalAiRequest): Promise<string | null> {
    const messages = localAiMessages(input);
    const status = this.status();
    if (status.modelId !== modelId) throw new Error('The selected model changed. Try again.');
    if (status.phase === 'unavailable') throw new Error(status.message);
    if (status.phase === 'missing' || status.downloads[modelId] !== undefined) throw new Error('Download the model before using Ask AI.');
    if (this.inference) throw new Error('Local AI is already answering another request.');

    clearTimeout(this.idle);
    const controller = new AbortController();
    const operation: Inference = { id, controller, phase: this.runtime ? 'answering' : 'loading' };
    this.inference = operation;
    try {
      const socket = this.runtime?.socket ?? await this.start(controller.signal);
      operation.phase = 'answering';
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
      const sqlOnly = input.mode === 'draft' || input.mode === 'edit';
      const gemma = modelId.startsWith('gemma-4-');
      const maxTokens = { title: 96, edit: 1600, draft: 600, discuss: gemma ? 900 : 600, explain: 600 }[input.mode];
      const response = await localRequest(socket, '/v1/chat/completions', signal, {
        messages, stream: false, temperature: sqlOnly ? 0 : gemma ? 1 : 0.2,
        max_tokens: maxTokens,
        ...(gemma && !sqlOnly ? { top_p: 0.95, top_k: 64 } : {}),
        ...(modelId === 'qwen3-4b' || gemma ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      });
      const choice = JSON.parse(response).choices?.[0];
      if (choice?.finish_reason === 'length') throw new Error('The answer exceeded the output limit. Try a shorter request.');
      const answer: unknown = choice?.message?.content;
      if (typeof answer !== 'string') throw new Error('The local model returned an invalid response.');
      return localAiAnswer(input, answer);
    } catch (error) {
      if (controller.signal.aborted) return null;
      if (operation.phase === 'loading') this.stopRuntime();
      throw error;
    } finally {
      this.inference = undefined;
      if (this.runtime) this.idle = setTimeout(() => this.stopRuntime(), 60_000).unref();
    }
  }

  cancel(id: string): void {
    if (this.inference?.id === id && this.inference) {
      this.inference.controller.abort();
      this.stopRuntime();
    }
  }

  close(): void {
    for (const modelId of this.transfers.keys()) this.cancelDownload(modelId);
    this.inference?.controller.abort();
    this.stopRuntime();
  }

  private async start(signal: AbortSignal): Promise<string> {
    // A private Unix socket keeps prompts off the network and avoids a TCP port or separate service.
    const directory = await mkdtemp('/tmp/earthql-ai-');
    if (signal.aborted) {
      await rm(directory, { recursive: true, force: true });
      signal.throwIfAborted();
    }
    const socket = join(directory, 'ai.sock');
    // Avoid inheriting llama.cpp overrides from the launching shell.
    const child = spawn(this.binary, [
      '--model', join(this.directory, LOCAL_AI_MODELS[this.modelId].file), '--host', socket, '--ctx-size', '8192',
      '--parallel', '1', '--no-webui', '--offline',
    ], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: this.directory, TMPDIR: directory } });
    const runtime = { child, socket };
    this.runtime = runtime;
    let exited = false;
    child.once('error', () => { exited = true; });
    child.once('close', () => {
      exited = true;
      if (this.runtime === runtime) this.runtime = undefined;
      void rm(directory, { recursive: true, force: true }).catch(() => {});
    });

    const startup = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    while (!startup.aborted && !exited) {
      try {
        await localRequest(socket, '/health', startup);
        signal.throwIfAborted();
        return socket;
      } catch {
        await delay(250, undefined, { signal: startup }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    throw new Error(exited ? 'The Local AI runtime could not start.' : 'The model took too long to load. Try again.');
  }

  private stopRuntime(): void {
    clearTimeout(this.idle);
    this.runtime?.child.kill('SIGKILL');
    this.runtime = undefined;
  }
}
