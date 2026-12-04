import type { TreeNode } from '@earthql/core';
import { MaterialIcon, type MaterialIconName } from './MaterialIcon';

const symbols: Record<TreeNode['kind'] | 'sql' | 'create', MaterialIconName> = {
  table: 'data',
  view: 'view',
  database: 'database',
  schema: 'structure',
  catalog: 'groups',
  sql: 'sql',
  create: 'create',
};

export function ObjectIcon({ kind }: { kind: keyof typeof symbols }) {
  return <MaterialIcon className="object-icon" name={symbols[kind]} size={18} />;
}
