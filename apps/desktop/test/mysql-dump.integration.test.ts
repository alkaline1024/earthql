// Runs against a disposable MySQL instance when mysqld is available on PATH.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import { expect, it, vi } from 'vitest';
import { mysqlDriver } from '@earthql/driver-mysql';
import { runGridSave, type ObjectPath } from '@earthql/core';
import type { SessionManager } from '../src/main/sessions';
import { cancelTableFileJob, exportTables, importTable, readTableImport } from '../src/main/table-files';

const dialogs = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), send: vi.fn() }));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => ({ webContents: { send: dialogs.send } }) }, dialog: dialogs,
}));

it.skipIf(spawnSync('mysqld', ['--version']).status !== 0).each(['current gzip', 'legacy SQL'])(
  'restores a %s dump from demand only to the selected demand_dev database', async (format) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'eq-mysql-'));
  const socketPath = path.join(directory, 'mysql.sock');
  const args = ['--no-defaults', '--datadir=' + path.join(directory, 'data'), '--log-error=' + path.join(directory, 'mysql.log')];
  try {
    execFileSync('mysqld', [...args, '--initialize-insecure']);
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = (listener.address() as AddressInfo).port;
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    const server = spawn('mysqld', [...args, '--bind-address=127.0.0.1', '--port=' + port, '--mysqlx=OFF', '--socket=' + socketPath]);
    const stopped = once(server, 'exit');
    try {
      const connect = () => mysql.createConnection({ socketPath, user: 'root' });
      let admin: mysql.Connection | undefined;
      for (let attempt = 0; attempt < 200 && server.exitCode === null; attempt++) {
        admin = await connect().catch(() => undefined);
        if (admin) break;
        await delay(100);
      }
      if (!admin) throw new Error('Disposable MySQL failed to start');
      const connection = (id: string) => mysqlDriver.connect({
        id, name: id, driver: 'mysql', database: 'demand', host: '127.0.0.1', port, user: 'root',
        tls: { mode: 'disable' }, env: { name: 'Test', color: '#888' }, createdAt: 0, updatedAt: 0,
      }, {});
      const source = connection('source');
      const target = connection('target');
      const session = (id: string) => {
        if (id === 'source') return source;
        if (id === 'target') return target;
        throw new Error('Unexpected session ' + id);
      };
      try {
        await admin.query('CREATE DATABASE demand');
        await admin.query('CREATE DATABASE demand_dev');
        await admin.query('CREATE TABLE demand.items (id INT PRIMARY KEY)');
        await admin.query('INSERT INTO demand.items VALUES (1)');
        await admin.query('CREATE TABLE demand_dev.items (old_column INT)');
        await admin.query('INSERT INTO demand_dev.items VALUES (42)');
        const sessions = { get: (id: string) => ({ conn: session(id) }), structure: (id: string, object: ObjectPath) => session(id).getStructure(object),
          errorFor: (id: string, error: unknown) => session(id).classifyError(error) } as unknown as SessionManager;
        const file = path.join(directory, 'items.sql.gz');
        dialogs.showSaveDialog.mockResolvedValue({ filePath: file });
        const result = await exportTables(sessions, 'export', 'source', [{
          object: { database: 'demand', name: 'items' }, drop: true, structure: true, data: true,
        }], { format: 'sql', gzip: true, suggestedName: 'items', delimiter: ',', quote: 'needed', lineBreak: '\n',
          decimal: '.', headers: true, nullToEmpty: true, replaceLineBreaks: false, bom: false });
        expect(result).toMatchObject({ status: 'ok', rows: 1 });
        const legacy = format === 'legacy SQL';
        const input = legacy ? path.join(directory, 'legacy.sql') : file;
        if (legacy) {
          await writeFile(input, [
            '-- EarthQL export: demand.items',
            'DROP TABLE IF EXISTS `demand`.`items`;',
            'CREATE TABLE `items` (id INT PRIMARY KEY);',
            'INSERT INTO `demand`.`items` (id) VALUES (1);',
          ].join('\n'));
        }
        dialogs.showOpenDialog.mockResolvedValue({ filePaths: [input] });
        // A post-export row detects even a DROP followed by recreation with the exported data.
        await admin.query('INSERT INTO demand.items VALUES (99)');
        const preview = await readTableImport(sessions, 'target', { database: 'demand_dev', name: 'items' }, 'sql', { headers: true, delimiter: ',' });
        expect(preview?.sqlDestination).toMatchObject({ profileId: 'target', database: 'demand_dev' });
        const table = legacy ? '`demand_dev`.`items`' : '`items`';
        expect(preview?.sqlPreview).toContain(`DROP TABLE IF EXISTS ${table}`);
        expect(preview?.sqlPreview).toContain(`INSERT INTO ${table}`);
        expect(preview?.sqlPreview).not.toContain('`demand`.`items`');
        expect((await admin.query('SELECT * FROM demand_dev.items'))[0]).toEqual([{ old_column: 42 }]);
        expect(await importTable(sessions, preview!.token, {}, false)).toMatchObject({ status: 'ok', statements: 3 });
        expect((await admin.query('SELECT * FROM demand_dev.items'))[0]).toEqual([{ id: 1 }]);
        expect((await admin.query('SELECT * FROM demand.items ORDER BY id'))[0]).toEqual([{ id: 1 }, { id: 99 }]);
        if (!legacy) {
          await admin.query('CREATE TABLE demand.sale (id INT PRIMARY KEY, reports_to INT, FOREIGN KEY (reports_to) REFERENCES sale(id)) ENGINE=InnoDB');
          await admin.query('INSERT INTO demand.sale VALUES (3, NULL), (2, 3), (1, 2), (4, 4)');
          await admin.query('CREATE TABLE demand_dev.sale (id INT PRIMARY KEY)');
          const saleFile = path.join(directory, 'sale.sql.gz');
          dialogs.showSaveDialog.mockResolvedValue({ filePath: saleFile });
          dialogs.showOpenDialog.mockResolvedValue({ filePaths: [saleFile] });
          const sales = await exportTables(sessions, 'sales', 'source', [{
            object: { database: 'demand', name: 'sale' }, drop: true, structure: true, data: true,
          }], { format: 'sql', gzip: true, suggestedName: 'sale', delimiter: ',', quote: 'needed', lineBreak: '\n',
            decimal: '.', headers: true, nullToEmpty: true, replaceLineBreaks: false, bom: false });
          expect(sales).toMatchObject({ status: 'ok', rows: 4 });
          const salePreview = await readTableImport(sessions, 'target', { database: 'demand_dev', name: 'sale' }, 'sql', { headers: true, delimiter: ',' });
          expect(await importTable(sessions, salePreview!.token, {}, false)).toMatchObject({ status: 'ok', rows: 4 });
          expect((await admin.query('SELECT * FROM demand_dev.sale ORDER BY id'))[0]).toEqual([
            { id: 1, reports_to: 2 }, { id: 2, reports_to: 3 }, { id: 3, reports_to: null }, { id: 4, reports_to: 4 },
          ]);

          const object = { database: 'demand_dev', name: 'items' };
          await admin.query(`ALTER TABLE demand_dev.items ADD note VARCHAR(20) NOT NULL DEFAULT 'original'`);
          await admin.query('INSERT INTO demand_dev.items (id) VALUES (2)');
          const stored = [{ id: 1, note: 'original' }, { id: 2, note: 'original' }];

          // A failed second INSERT must undo a successful first INSERT in the same dump.
          const dataFile = path.join(directory, 'data.sql');
          dialogs.showOpenDialog.mockResolvedValue({ filePaths: [dataFile] });
          await writeFile(dataFile, 'INSERT INTO `demand` /* source */ . `items` (id) VALUES (3); INSERT INTO items (id) VALUES (1);');
          const atomicPreview = await readTableImport(sessions, 'target', object, 'sql', { headers: true, delimiter: ',' });
          expect(atomicPreview?.atomic).toBe(true);
          expect(await importTable(sessions, atomicPreview!.token, {}, false)).toMatchObject({ status: 'error', statements: 0, rows: 0 });
          expect((await admin.query('SELECT * FROM demand_dev.items ORDER BY id'))[0]).toEqual(stored);
          await writeFile(dataFile, 'INSERT INTO items (id) VALUES (3);');
          const successPreview = await readTableImport(sessions, 'target', object, 'sql', { headers: true, delimiter: ',' });
          expect(await importTable(sessions, successPreview!.token, {}, false)).toMatchObject({ status: 'ok', statements: 1, rows: 1 });

          const csvFile = path.join(directory, 'data.csv');
          await writeFile(csvFile, ['id', ...Array.from({ length: 100 }, (_, n) => String(n + 10)), '1'].join('\n'));
          dialogs.showOpenDialog.mockResolvedValue({ filePaths: [csvFile] });
          const csvPreview = await readTableImport(sessions, 'target', object, 'csv', { headers: true, delimiter: ',' });
          expect(csvPreview?.atomic).toBe(true);
          expect(await importTable(sessions, csvPreview!.token, { id: 'id' }, false)).toMatchObject({ status: 'error', rows: 0 });
          const cancelled = await readTableImport(sessions, 'target', object, 'csv', { headers: true, delimiter: ',' });
          dialogs.send.mockImplementationOnce(() => cancelTableFileJob(cancelled!.token));
          expect(await importTable(sessions, cancelled!.token, { id: 'id' }, false)).toMatchObject({ status: 'cancelled', rows: 0 });
          const beforeGridSave = [...stored, { id: 3, note: 'original' }];
          expect((await admin.query('SELECT * FROM demand_dev.items ORDER BY id'))[0]).toEqual(beforeGridSave);

          // The duplicate-key INSERT fails after the UPDATE and DELETE have both run.
          const grid = await target.getStructure(object);
          const changes = {
            updates: [{ key: [{ column: 'id', value: '1' }], changes: [{ column: 'note', original: 'original', value: 'edited' }] }],
            deletes: [{ key: [{ column: 'id', value: '2' }] }],
            inserts: [{ id: { kind: 'value' as const, value: '1' } }],
          };
          expect(await runGridSave(target, grid, changes)).toMatchObject({ status: 'error' });
          expect((await admin.query('SELECT * FROM demand_dev.items ORDER BY id'))[0]).toEqual(beforeGridSave);
          changes.inserts[0].id.value = '4';
          expect(await runGridSave(target, grid, changes)).toMatchObject({ status: 'ok', rowsAffected: 3 });
          expect((await admin.query('SELECT * FROM demand_dev.items ORDER BY id'))[0]).toEqual([
            { id: 1, note: 'edited' }, { id: 3, note: 'original' }, { id: 4, note: 'original' },
          ]);
        }
      } finally {
        await Promise.all([source.close(), target.close()]);
        await admin.end();
      }
    } finally {
      server.kill();
      await stopped;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
