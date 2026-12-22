import { open } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { makeError, scanSqlChunk, stripComments, type DriverId } from '@earthql/core';

import { importDecoder } from './table-file-formats';

const MAX_STATEMENT_BYTES = 64 * 1024 * 1024;
const SCAN_CHUNK = 128 * 1024;

export async function* readSqlDump(file: string, gzipExtension: boolean, driver: DriverId, onText?: (text: string) => void, encoding?: string): AsyncGenerator<string> {
  const handle = await open(file, 'r');
  try {
    const magic = Buffer.alloc(2);
    await handle.read(magic, 0, 2, 0);
    const input = handle.createReadStream({ start: 0, autoClose: false, highWaterMark: SCAN_CHUNK });
    const gzip = gzipExtension || (magic[0] === 0x1f && magic[1] === 0x8b);
    const inflate = gzip ? createGunzip() : undefined;
    if (inflate) {
      input.on('error', (error) => inflate.destroy(error));
      input.pipe(inflate);
    }
    const stream = inflate ?? input;
    const decoder = importDecoder(encoding);
    let pending = '';
    let startsLine = true;
    let nextScan = SCAN_CHUNK;

    function decode(chunk?: Buffer): string {
      try { return decoder.decode(chunk, { stream: chunk !== undefined }); }
      catch { throw makeError('config', 'The file could not be decoded with the selected encoding.'); }
    }

    function* takeStatements(final: boolean): Generator<string> {
      const { statements, consumed } = scanSqlChunk(pending, driver, final, startsLine, true);
      if (consumed) {
        startsLine = pending[consumed - 1] === '\n';
        pending = pending.slice(consumed);
      }
      if (Buffer.byteLength(pending) > MAX_STATEMENT_BYTES) oversizedStatement();
      // Back off rescanning a long statement until more of it is available.
      nextScan = Math.min(MAX_STATEMENT_BYTES, Math.max(SCAN_CHUNK, pending.length * 2));
      for (const { sql } of statements) {
        if (Buffer.byteLength(sql) > MAX_STATEMENT_BYTES) oversizedStatement();
        const command = /^(?:--|\/\*|#)/.test(sql) ? stripComments(sql, driver).trimStart() : sql;
        if (/^(?:DELIMITER\b|COPY\b[\s\S]*?\bFROM\s+stdin\b|\\)/i.test(command)) {
          throw makeError('unsupported', 'This dump contains native client commands. Use a plain SQL dump with INSERT statements.');
        }
        yield sql;
      }
    }

    try {
      for await (const chunk of stream) {
        const text = decode(chunk);
        onText?.(text);
        pending += text;
        if (pending.length >= nextScan) yield* takeStatements(false);
      }
      const tail = decode();
      onText?.(tail);
      pending += tail;
      yield* takeStatements(true);
    } catch (error) {
      if (gzip && (error as NodeJS.ErrnoException).code?.startsWith('Z_')) {
        throw makeError('config', 'The GZIP file is invalid or incomplete. Export the SQL dump again.');
      }
      throw error;
    } finally {
      if (inflate) input.unpipe(inflate);
      input.destroy();
      inflate?.destroy();
    }
  } finally {
    await handle.close();
  }
}

function oversizedStatement(): never {
  throw makeError('config', 'One SQL statement exceeds 64 MiB. Split this statement into smaller statements before importing.');
}
