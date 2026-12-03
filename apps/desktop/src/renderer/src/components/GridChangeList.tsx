import { gridRowId, type GridChanges } from '@earthql/core';

export function GridChangeList({ changes }: { changes: GridChanges }) {
  return (
    <ul className="grid-change-list">
      {changes.updates.map(({ key, changes }) => <li key={gridRowId(key)}>
        <strong>Update</strong> {key.map(({ column, value }) => `${column} = ${value}`).join(', ')}
        <ul>{changes.map(({ column, original, value, expression }) => <li key={column}>
          {column} <code>{original ?? 'NULL'}</code> → <code>{expression === 'now' ? 'NOW()' : expression === 'default' ? 'DEFAULT' : value ?? 'NULL'}</code>
        </li>)}</ul>
      </li>)}
      {changes.inserts.map((values, index) => <li key={`insert-${index}`}>
        <strong>Insert</strong>
        <ul>{Object.entries(values).map(([column, cell]) => <li key={column}>
          {column} <code>{cell.kind === 'value' ? cell.value : cell.kind === 'now' ? 'NOW()' : cell.kind.toUpperCase()}</code>
        </li>)}</ul>
      </li>)}
      {(changes.deletes ?? []).map(({ key }) => <li key={gridRowId(key)}>
        <strong>Delete</strong> {key.map(({ column, value }) => `${column} = ${value}`).join(', ')}
      </li>)}
    </ul>
  );
}
