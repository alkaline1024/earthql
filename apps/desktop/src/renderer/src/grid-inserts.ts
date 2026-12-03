import { canEditGridInsertColumn, cellToText, gridInputCell, gridRowId, type Cell, type ColumnInfo, type GridChanges, type GridRowKey, type InsertCell } from '@earthql/core';
import type { GridRowsClipboard } from './grid-clipboard';
import type { GridDraft } from './store';

export function gridDraftRowCount(draft: GridDraft | undefined): number {
  return new Set([...Object.keys(draft?.rows ?? {}), ...Object.keys(draft?.deletes ?? {})]).size + (draft?.inserts?.length ?? 0);
}

export function stageGridDeletes(draft: GridDraft | undefined, keys: GridRowKey[], insertIds: string[]): GridDraft | undefined {
  const deletes = { ...draft?.deletes };
  for (const key of keys) deletes[gridRowId(key)] = { key };
  const rows = Object.fromEntries(Object.entries(draft?.rows ?? {}).filter(([id]) => !deletes[id]));
  const ids = new Set(insertIds);
  const inserts = draft?.inserts?.filter(({ id }) => !ids.has(id));
  return Object.keys(rows).length || Object.keys(deletes).length || inserts?.length ? { rows, inserts, deletes } : undefined;
}

export function newGridRow(columns: ColumnInfo[], source?: Record<string, InsertCell>, duplicate = false): Record<string, InsertCell> {
  return Object.fromEntries(columns.map((column): [string, InsertCell] => {
    if (!canEditGridInsertColumn(column) || column.defaultValue !== null) {
      if (!source?.[column.name] || !canEditGridInsertColumn(column) || (duplicate && column.isPrimaryKey)) return [column.name, { kind: 'default' }];
    }
    if (source?.[column.name] && !(duplicate && column.isPrimaryKey)) {
      const cell = source[column.name];
      return [column.name, cell.kind === 'value' ? gridInputCell(column, cell.value) : { ...cell }];
    }
    return [column.name, column.nullable ? { kind: 'null' } : { kind: 'value', value: '' }];
  }));
}

export function gridDraftFromUndo(changes: GridChanges, newId: () => string): GridDraft {
  return {
    rows: Object.fromEntries(changes.updates.map((row) => [gridRowId(row.key), row])),
    deletes: Object.fromEntries((changes.deletes ?? []).map((row) => [gridRowId(row.key), row])),
    inserts: changes.inserts.map((values, index) => ({
      id: newId(), values, restoreIdentity: changes.restoreIdentity?.includes(index),
    })),
  };
}

/** Compose inverse saves in order, keeping guards against the currently stored values. */
export function appendGridUndo(draft: GridDraft | undefined, inverse: GridChanges, primaryKey: ColumnInfo[], newId: () => string): GridDraft {
  const rows = { ...draft?.rows };
  const deletes = { ...draft?.deletes };
  let inserts = [...(draft?.inserts ?? [])];
  const restoredId = (values: Record<string, InsertCell>) => gridRowId(primaryKey.map(({ name }) => {
    const cell = values[name];
    if (cell?.kind !== 'value') throw new Error('A restored row has no usable primary key.');
    return { column: name, value: cell.value };
  }));
  const checkValue = (expected: string | null, actual: string | null) => {
    if (expected !== actual) throw new Error('A row changed between saves. Save or discard the current Changes before continuing.');
  };
  const next = gridDraftFromUndo(inverse, newId);

  for (const [id, row] of Object.entries(next.rows)) {
    const restored = inserts.find((item) => restoredId(item.values) === id);
    if (restored) {
      const values = { ...restored.values };
      for (const change of row.changes) {
        const current = values[change.column];
        checkValue(change.original, current?.kind === 'value' ? current.value : null);
        values[change.column] = insertCell(change.value);
      }
      inserts = inserts.map((item) => item === restored ? { ...item, values } : item);
      continue;
    }
    if (deletes[id]) throw new Error('This row is pending deletion.');
    const changes = new Map(rows[id]?.changes.map((change) => [change.column, change]));
    for (const change of row.changes) {
      const prior = changes.get(change.column);
      if (prior) checkValue(change.original, prior.value);
      const original = prior ? prior.original : change.original;
      if (original === change.value) changes.delete(change.column);
      else changes.set(change.column, { ...change, original });
    }
    if (changes.size) rows[id] = { key: row.key, changes: [...changes.values()] };
    else delete rows[id];
  }

  for (const [id, row] of Object.entries(next.deletes ?? {})) {
    const restored = inserts.find((item) => restoredId(item.values) === id);
    if (restored) {
      for (const { column, value } of row.original ?? []) {
        const cell = restored.values[column];
        checkValue(value, cell?.kind === 'value' ? cell.value : null);
      }
      inserts = inserts.filter((item) => item !== restored);
      continue;
    }
    if (deletes[id]) throw new Error('This row is already pending deletion.');
    const guards = new Map(row.original?.map(({ column, value }) => [column, value]));
    for (const change of rows[id]?.changes ?? []) {
      if (guards.has(change.column)) checkValue(guards.get(change.column)!, change.value);
      guards.set(change.column, change.original);
    }
    delete rows[id];
    deletes[id] = { ...row, original: [...guards].map(([column, value]) => ({ column, value })) };
  }
  inserts.push(...(next.inserts ?? []));
  return { rows, inserts, deletes };
}

export function gridChangesForSave(columns: ColumnInfo[], changes: GridChanges): GridChanges {
  const known = new Map(columns.map((column) => [column.name, column]));
  return {
    ...changes,
    updates: changes.updates.map((row) => ({ ...row, changes: row.changes.map((change) => {
      const column = known.get(change.column);
      return column && change.expression === undefined && gridInputCell(column, change.value).kind === 'now' ?
        { ...change, value: null, expression: 'now' as const } : change;
    }) })),
    inserts: changes.inserts.map((row) => Object.fromEntries(Object.entries(row).map(([name, cell]) => {
      const column = known.get(name);
      return [name, column && cell.kind === 'value' ? gridInputCell(column, cell.value) : cell];
    }))),
  };
}

export function insertCell(value: Cell): InsertCell {
  return value === null ? { kind: 'null' } : { kind: 'value', value: cellToText(value) };
}

export function pastedGridRows(columns: ColumnInfo[], displayedColumns: string[], clipboard: GridRowsClipboard): Record<string, InsertCell>[] {
  const names = clipboard.columns ?? displayedColumns;
  if (new Set(names).size !== names.length || names.length !== displayedColumns.length ||
    names.some((name) => !displayedColumns.includes(name))) {
    throw new Error('The copied columns do not match this table. Paste rows with the same columns.');
  }
  if (!clipboard.rows.length || clipboard.rows.some((row) => row.length !== names.length)) {
    throw new Error(`Paste rows with exactly ${names.length} columns.`);
  }
  return clipboard.rows.map((row, r) => newGridRow(columns, Object.fromEntries(names.map((name, i) => [
    name, clipboard.defaults?.[r]?.[i] ? { kind: 'default' } : clipboard.now?.[r]?.[i] ? { kind: 'now' } : insertCell(row[i]),
  ]))));
}
