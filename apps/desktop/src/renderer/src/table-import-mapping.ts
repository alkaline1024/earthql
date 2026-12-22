import type { TableImportMatch, TableImportPreview } from '../../shared/api';

/** Reserve exact name matches before falling back to position, so columns cannot be mapped twice. */
export function matchImportColumns(
  columns: string[], targets: TableImportPreview['targetColumns'], strategy: TableImportMatch,
): Record<string, string> {
  const writable = targets.filter((target) => !target.generated);
  const matches = new Map<string, string>();
  const used = new Set<string>();
  const insensitive = strategy.endsWith('-insensitive');
  if (strategy !== 'order') {
    for (const source of columns) {
      const match = writable.find((target) => target.name === source);
      if (match) { matches.set(source, match.name); used.add(match.name); }
    }
    if (insensitive) {
      for (const source of columns) {
        if (matches.has(source)) continue;
        const candidates = writable.filter((target) => !used.has(target.name) && target.name.toLowerCase() === source.toLowerCase());
        if (candidates.length === 1) { matches.set(source, candidates[0].name); used.add(candidates[0].name); }
      }
    }
  }
  if (strategy === 'order' || strategy.startsWith('name-order')) {
    columns.forEach((source, index) => {
      const target = writable[index];
      if (!matches.has(source) && target && !used.has(target.name)) {
        matches.set(source, target.name); used.add(target.name);
      }
    });
  }
  return Object.fromEntries(columns.map((source) => [source, matches.get(source) ?? '']));
}
