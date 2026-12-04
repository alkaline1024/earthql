import { describePath, type ObjectPath, type TableStructure, type TreeNode } from '@earthql/core';

export interface SchemaSnapshot {
  objects: TableStructure[];
  errors: string[];
}

export async function readSchema(options: {
  parent: TreeNode | null;
  children(parent: TreeNode | null): Promise<TreeNode[]>;
  structure(path: ObjectPath): Promise<TableStructure>;
  errorMessage(error: unknown): string;
  cancelled(): boolean;
  progress(done: number, total: number): void;
}): Promise<SchemaSnapshot> {
  const objects: TableStructure[] = [];
  const errors: string[] = [];
  const nodes = (await options.children(options.parent)).filter((node) =>
    !node.hasChildren && (node.kind === 'table' || node.kind === 'view') && node.path.name);
  for (const [index, node] of nodes.entries()) {
    if (options.cancelled()) break;
    const object = { ...node.path, name: node.path.name! };
    try {
      const structure = await options.structure(object);
      if (options.cancelled()) break;
      objects.push(structure);
      for (const [name, status] of [['columns', structure.columnsStatus], ['indexes', structure.indexesStatus], ['constraints', structure.constraintsStatus]] as const) {
        if (status.state === 'denied' || status.state === 'unsupported') errors.push(`${describePath(object)} ${name}: ${status.message}`);
      }
      for (const constraint of structure.constraints) {
        if (!/FOREIGN KEY/i.test(constraint.type)) continue;
        if (!constraint.foreignTarget) {
          errors.push(`${describePath(object)} ${constraint.name}: foreign-key target metadata is unavailable.`);
        } else if (!constraint.columns.length || constraint.columns.length !== constraint.foreignTarget.columns.length) {
          errors.push(`${describePath(object)} ${constraint.name}: foreign-key column metadata is incomplete.`);
        }
      }
    } catch (error) {
      if (options.cancelled()) break;
      errors.push(`${describePath(object)}: ${options.errorMessage(error)}`);
    }
    options.progress(index + 1, nodes.length);
  }
  return { objects, errors };
}

export function schemaObjectKey(path: ObjectPath): string {
  return JSON.stringify([path.catalog ?? '', path.database ?? '', path.schema ?? '', path.name]);
}

export function schemaDiagram(snapshot: SchemaSnapshot, selected?: ReadonlySet<string>) {
  const nodes = snapshot.objects.filter((object) => object.kind === 'table').map((object) => ({
    key: schemaObjectKey(object.object), path: object.object, columns: object.columns.map((column) => column.name), external: false,
  }));
  const keys = new Set(nodes.map((node) => node.key));
  const edges: { key: string; source: string; target: string; sourceColumns: string[]; targetColumns: string[]; label: string }[] = [];
  for (const object of snapshot.objects) {
    if (object.kind !== 'table') continue;
    for (const [index, constraint] of object.constraints.entries()) {
      if (!constraint.foreignTarget) continue;
      const target = schemaObjectKey(constraint.foreignTarget.object);
      if (!keys.has(target)) {
        nodes.push({ key: target, path: constraint.foreignTarget.object, columns: [], external: true });
        keys.add(target);
      }
      const source = schemaObjectKey(object.object);
      edges.push({ key: JSON.stringify([source, index, constraint.name, target]), source, target,
        sourceColumns: constraint.columns, targetColumns: constraint.foreignTarget.columns,
        label: `${constraint.name}: ${constraint.columns.join(', ')} → ${constraint.foreignTarget.columns.join(', ')}` });
    }
  }
  if (!selected) return { nodes, edges };
  const relevantEdges = edges.filter((edge) => selected.has(edge.source) || selected.has(edge.target));
  const relevantKeys = new Set([...selected, ...relevantEdges.flatMap((edge) => [edge.source, edge.target])]);
  return { nodes: nodes.filter((node) => relevantKeys.has(node.key)), edges: relevantEdges };
}
