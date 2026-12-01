import { makeError, type Cell, type ConstraintInfo, type ResultColumn } from '@earthql/core';

/** Topologically order the rows of a table that references itself. */
export function orderMysqlRows(rows: Cell[][], columns: ResultColumn[], constraints: ConstraintInfo[]): Cell[][] {
  const dependents = rows.map((): number[] => []);
  const remainingParents = rows.map(() => 0);
  const indexes = new Map(columns.map(({ name }, index) => [name, index]));
  const indexesFor = (names: string[]) => names.map((name) => {
    const index = indexes.get(name);
    if (index === undefined) throw makeError('unsupported', 'The result is missing a self-referencing foreign key column.');
    return index;
  });

  for (const constraint of constraints) {
    const childColumns = indexesFor(constraint.columns);
    const parentColumns = indexesFor(constraint.foreignTarget!.columns);
    const keyFor = (row: Cell[], keys: number[]) => {
      const values = keys.map((key) => row[key]);
      return values.includes(null) ? undefined : JSON.stringify(values);
    };
    const parentsByKey = new Map<string, number>();
    rows.forEach((row, index) => {
      const key = keyFor(row, parentColumns);
      if (key === undefined) return;
      if (parentsByKey.has(key)) throw makeError('unsupported', `Cannot uniquely order rows for foreign key “${constraint.name}”.`);
      parentsByKey.set(key, index);
    });
    rows.forEach((row, index) => {
      const key = keyFor(row, childColumns);
      if (key === undefined) return;
      const parent = parentsByKey.get(key);
      if (parent === undefined) throw makeError('unsupported', `Cannot match the parent row for foreign key “${constraint.name}”.`);
      if (parent === index) return; // MySQL permits a row that references its own key.
      dependents[parent].push(index);
      remainingParents[index]++;
    });
  }

  const ready: number[] = [];
  remainingParents.forEach((count, index) => { if (count === 0) ready.push(index); });
  for (let head = 0; head < ready.length; head++) {
    for (const child of dependents[ready[head]]) {
      if (--remainingParents[child] === 0) ready.push(child);
    }
  }
  if (ready.length !== rows.length) throw makeError('unsupported', 'The table contains a cycle between rows linked by a foreign key. Use a native database backup tool for this table.');
  return ready.map((index) => rows[index]);
}
