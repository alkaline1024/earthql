import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const version = 'b13004';
const digest = 'fff2280a4b4dd78344554d5c418517f9d24bbc62719bd65ae249669f63cec9ac';
const destination = fileURLToPath(new URL('../apps/desktop/build/local-ai/', import.meta.url));
const marker = join(destination, digest);
if (await Promise.all([marker, join(destination, 'llama-server')].map((file) =>
  access(file).then(() => true, () => false),
)).then((files) => files.every(Boolean))) process.exit(0);

const temporary = await mkdtemp(join(tmpdir(), 'earthql-llama-'));
try {
  const archive = join(temporary, 'llama.tar.gz');
  const url = 'https://github.com/ggml-org/llama.cpp/releases/download/' + version + '/llama-' + version + '-bin-macos-arm64.tar.gz';
  console.log('Staging llama.cpp ' + version + ' for EarthQL');
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error('llama.cpp download failed (HTTP ' + response.status + ').');
  await pipeline(response.body, createWriteStream(archive));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== digest) throw new Error('llama.cpp archive checksum mismatch.');
  execFileSync('tar', ['-xzf', archive, '-C', temporary]);

  const source = join(temporary, 'llama-' + version);
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  for (const file of await readdir(source)) {
    const sharedLibrary = file.endsWith('.dylib') && !file.endsWith('-impl.dylib');
    if (sharedLibrary || ['llama-server', 'libllama-server-impl.dylib', 'LICENSE'].includes(file)) {
      await cp(join(source, file), join(destination, file), { verbatimSymlinks: true });
    }
  }
  await writeFile(marker, version);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
