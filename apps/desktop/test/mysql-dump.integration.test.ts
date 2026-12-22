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
import { copyMysqlTables, mysqlDriver } from '@earthql/driver-mysql';
import { runGridSave, type ObjectPath } from '@earthql/core';
import type { SessionManager } from '../src/main/sessions';
import { cancelTableFileJob, exportTables, importTable, readTableImport } from '../src/main/table-files';

const dialogs = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), send: vi.fn() }));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => ({ webContents: { send: dialogs.send } }) }, dialog: dialogs,
}));

it.skipIf(spawnSync('mysqld', ['--version']).status !== 0).each(['current gzip', 'legacy SQL', 'TablePlus SQL', 'TablePlus real exports', 'direct copy'])(
  'copies only to the selected demand_dev database using %s', async (format) => {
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
      const connection = (id: string, user = 'root', database = 'demand') => mysqlDriver.connect({
        id, name: id, driver: 'mysql', database, host: '127.0.0.1', port, user,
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
        if (format === 'TablePlus real exports') {
          await exerciseTablePlusExports(admin, sessions, directory);
          return;
        }
        if (format === 'direct copy') {
          const limited = connection('limited', 'copy_target', 'demand_dev');
          try { await exerciseDirectCopy(admin, source, limited); }
          finally { await limited.close(); }
          return;
        }
        const file = path.join(directory, 'items.sql.gz');
        dialogs.showSaveDialog.mockResolvedValue({ filePath: file });
        const result = await exportTables(sessions, 'export', 'source', [{
          object: { database: 'demand', name: 'items' }, drop: true, structure: true, data: true,
        }], { format: 'sql', gzip: true, suggestedName: 'items', delimiter: ',', quote: 'needed', lineBreak: '\n',
          decimal: '.', headers: true, nullToEmpty: true, replaceLineBreaks: false, bom: false });
        expect(result).toMatchObject({ status: 'ok', rows: 1 });
        const tablePlus = format === 'TablePlus SQL';
        const legacy = format === 'legacy SQL' || tablePlus;
        const input = legacy ? path.join(directory, 'legacy.sql') : file;
        if (legacy) {
          await writeFile(input, [
            tablePlus ? '-- TablePlus SQL dump: demand.items' : '-- EarthQL export: demand.items',
            ...(tablePlus ? [
              '/*!40101 SET NAMES utf8mb4 */;',
              '/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;',
              "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;",
            ] : []),
            'DROP TABLE IF EXISTS `demand`.`items`;',
            'CREATE TABLE `items` (id INT PRIMARY KEY);',
            'INSERT INTO `demand`.`items` (id) VALUES (1);',
            ...(tablePlus ? [
              '/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;',
              '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;',
            ] : []),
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
        expect(await importTable(sessions, preview!.token, {}, false)).toMatchObject({ status: 'ok', statements: tablePlus ? 8 : 3 });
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

/** Files captured directly from TablePlus 27.5.0 (862) on the generated four-row MySQL fixture. */
async function exerciseTablePlusExports(admin: mysql.Connection, sessions: SessionManager, directory: string) {
  const fixture = path.join(import.meta.dirname, 'fixtures', 'tableplus-27.5');
  const target = { database: 'demand_dev', name: 'sample' };
  const importFile = async (file: string, format: 'csv' | 'json' | 'sql', object: ObjectPath) => {
    dialogs.showOpenDialog.mockResolvedValue({ filePaths: [file] });
    const preview = (await readTableImport(sessions, 'target', object, format, { headers: true, delimiter: ',', csvNulls: 'literal' }))!;
    const mapping = Object.fromEntries(preview.columns.map((column) => [column, column]));
    expect(await importTable(sessions, preview.token, mapping, false)).toMatchObject({ status: 'ok', rows: 4 });
  };
  await importFile(path.join(fixture, 'sample.sql'), 'sql', target);
  const select = (table: string) => admin.query("SELECT CAST(id AS CHAR) id, HEX(label) label, HEX(details) details, CAST(amount AS CHAR) amount, CAST(happened AS CHAR) happened, HEX(payload) payload, CAST(document AS CHAR) document, active FROM " + table + " ORDER BY id");
  const [original] = await select('demand_dev.sample');
  expect(original).toMatchObject([
    { id: '9223372036854775807', amount: '12345678901234567890.123456789012345678', payload: '00FF414243' },
    { id: '9223372036854775808', label: '', details: '4E554C4C', payload: '' },
    { id: '9223372036854775809', label: '4E554C4C', details: null, payload: null },
    { id: '9223372036854775810', label: null, details: '', payload: 'ABCD' },
  ]);
  for (const format of ['csv', 'json'] as const) {
    const table = 'from_' + format;
    await admin.query('CREATE TABLE demand_dev.' + table + ' LIKE demand_dev.sample');
    await importFile(path.join(fixture, 'sample.' + format), format, { ...target, name: table });
    const [actual] = await select('demand_dev.' + table);
    if (format === 'json') expect(actual).toEqual(original);
    else {
      // TablePlus emitted both the literal string NULL and SQL NULL as the same unquoted token.
      const expected = (original as mysql.RowDataPacket[]).map((row) => ({ ...row }));
      expected[1].details = null; expected[2].label = null;
      expect(actual).toEqual(expected);
    }
  }
  // EarthQL must preserve all fields when it exports CSV and JSON and reads them back itself.
  for (const format of ['csv', 'json', 'sql'] as const) {
    const file = path.join(directory, 'earthql.' + format);
    dialogs.showSaveDialog.mockResolvedValue({ filePath: file });
    expect(await exportTables(sessions, 'format-' + format, 'target', [{ object: target, data: true, structure: format === 'sql', drop: format === 'sql' }], {
      format, suggestedName: 'earthql', delimiter: ',', quote: 'needed', lineBreak: '\n', decimal: '.', headers: true, nullToEmpty: false, replaceLineBreaks: false, bom: false, gzip: false,
    })).toMatchObject({ status: 'ok', rows: 4 });
    const table = 'roundtrip_' + format;
    if (format === 'sql') {
      await admin.query('CREATE DATABASE sql_roundtrip');
      await importFile(file, 'sql', { database: 'sql_roundtrip', name: 'sample' });
      expect((await select('sql_roundtrip.sample'))[0]).toEqual(original);
    } else {
      await admin.query('CREATE TABLE demand_dev.' + table + ' LIKE demand_dev.sample');
      await importFile(file, format, { ...target, name: table });
      expect((await select('demand_dev.' + table))[0]).toEqual(original);
    }
  }
  // MySQL AUTO_INCREMENT is writable, including an explicit zero from a TablePlus dump.
  await admin.query('CREATE TABLE demand_dev.identity_source (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20))');
  const identityCsv = path.join(directory, 'identity.csv');
  await writeFile(identityCsv, 'id,name\n0,zero\n5,five');
  dialogs.showOpenDialog.mockResolvedValue({ filePaths: [identityCsv] });
  const identityTarget = { database: 'demand_dev', name: 'identity_source' };
  const identityPreview = (await readTableImport(sessions, 'target', identityTarget, 'csv', { headers: true, delimiter: ',' }))!;
  expect(identityPreview.targetColumns[0].generated).toBe(false);
  expect(await importTable(sessions, identityPreview.token, { id: 'id', name: 'name' }, false)).toMatchObject({ status: 'ok', rows: 2 });
  expect((await admin.query('SELECT * FROM demand_dev.identity_source ORDER BY id'))[0]).toEqual([{ id: 0, name: 'zero' }, { id: 5, name: 'five' }]);
  const identityDump = path.join(directory, 'identity.sql');
  dialogs.showSaveDialog.mockResolvedValue({ filePath: identityDump });
  expect(await exportTables(sessions, 'identity-sql', 'target', [{ object: identityTarget, data: true, structure: true, drop: true }], {
    format: 'sql', suggestedName: 'identity', delimiter: ',', quote: 'needed', lineBreak: '\n', decimal: '.', headers: true, nullToEmpty: false, replaceLineBreaks: false, bom: false, gzip: false,
  })).toMatchObject({ status: 'ok', rows: 2 });
  dialogs.showOpenDialog.mockResolvedValue({ filePaths: [identityDump] });
  const restored = (await readTableImport(sessions, 'target', { database: 'sql_roundtrip', name: 'identity_source' }, 'sql', { headers: true, delimiter: ',' }))!;
  expect(await importTable(sessions, restored.token, {}, false)).toMatchObject({ status: 'ok', rows: 2 });
  expect((await admin.query('SELECT * FROM sql_roundtrip.identity_source ORDER BY id'))[0]).toEqual([{ id: 0, name: 'zero' }, { id: 5, name: 'five' }]);

}

async function exerciseDirectCopy(admin: mysql.Connection, source: ReturnType<typeof mysqlDriver.connect>, target: ReturnType<typeof mysqlDriver.connect>) {
  for (const db of ['demand', 'demand_dev']) {
    await admin.query(`CREATE TABLE ${db}.a (id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT, partner INT NOT NULL,
      precision_value DECIMAL(30,10), payload VARBINARY(8), flags BIT(8), created_at TIMESTAMP(6), doc JSON,
      doubled INT GENERATED ALWAYS AS (partner * 2) STORED)`);
    await admin.query(`CREATE TABLE ${db}.b (id INT PRIMARY KEY, partner BIGINT UNSIGNED NOT NULL,
      CONSTRAINT fk_b FOREIGN KEY (partner) REFERENCES ${db}.a(id))`);
    await admin.query(`ALTER TABLE ${db}.a ADD CONSTRAINT fk_a FOREIGN KEY (partner) REFERENCES ${db}.b(id)`);
  }
  await admin.query('SET SESSION FOREIGN_KEY_CHECKS = 0');
  await admin.query(`INSERT INTO demand.a (id, partner, precision_value, payload, flags, created_at, doc)
    VALUES (18446744073709551610, 8, 12345678901234567890.1234567890, X'00FF20', b'10000001', '2025-01-10 10:30:20.123456', '{"precise":9007199254740993}')`);
  await admin.query('INSERT INTO demand.b VALUES (8, 18446744073709551610)');
  await admin.query('SET SESSION FOREIGN_KEY_CHECKS = 1');
  const copy = { sourceDatabase: 'demand', targetDatabase: 'demand_dev', tables: ['a', 'b'] };
  await admin.query("CREATE USER 'copy_target'@'127.0.0.1'");
  await admin.query("GRANT SELECT, INSERT ON demand_dev.* TO 'copy_target'@'127.0.0.1'");
  await expect(copyMysqlTables(source, target, copy, false)).rejects.toThrow('needs a direct TRIGGER privilege');
  await admin.query("GRANT TRIGGER ON demand_dev.* TO 'copy_target'@'127.0.0.1'");
  await expect(copyMysqlTables(source, target, copy, false)).resolves.toBe(0);
  expect((await admin.query('SELECT id FROM demand_dev.a'))[0]).toEqual([]);

  // The run checks all structures again, even after a successful preflight.
  await admin.query('ALTER TABLE demand_dev.b ADD COLUMN extra INT');
  await expect(copyMysqlTables(source, target, copy, true)).rejects.toThrow('Structure mismatch for `b`');
  expect((await admin.query('SELECT id FROM demand_dev.a'))[0]).toEqual([]);
  await admin.query('ALTER TABLE demand_dev.b DROP COLUMN extra');

  // Excluding the destination parent would break the foreign key. Nothing commits.
  await expect(copyMysqlTables(source, target, { ...copy, tables: ['a'] }, true)).rejects.toThrow('Foreign key fk_a');
  expect((await admin.query('SELECT id FROM demand_dev.a'))[0]).toEqual([]);

  await admin.query('CREATE TRIGGER demand_dev.copy_guard BEFORE INSERT ON demand_dev.b FOR EACH ROW SET NEW.id = 1');
  await expect(copyMysqlTables(source, target, copy, false)).rejects.toThrow('INSERT trigger');
  await admin.query('DROP TRIGGER demand_dev.copy_guard');

  const competingCopies = await Promise.allSettled([
    copyMysqlTables(source, target, copy, true),
    copyMysqlTables(source, target, copy, true),
  ]);
  expect(competingCopies.filter(({ status }) => status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 2 }]);
  const values = "CAST(id AS CHAR) AS id, precision_value, HEX(payload) AS payload, CAST(flags AS UNSIGNED) AS flags, CAST(created_at AS CHAR) AS created_at, CAST(doc AS CHAR) AS doc, doubled";
  expect((await admin.query(`SELECT ${values} FROM demand_dev.a`))[0]).toEqual((await admin.query(`SELECT ${values} FROM demand.a`))[0]);
  expect((await admin.query('SELECT id, CAST(partner AS CHAR) AS partner FROM demand_dev.b'))[0]).toEqual([
    { id: 8, partner: '18446744073709551610' },
  ]);
  await expect(copyMysqlTables(source, target, copy, true)).rejects.toThrow('must be empty');
}
