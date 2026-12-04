import type { ObjectPath, TableStructure, TreeNode } from '@earthql/core';
import type { OpenConnection } from './api';

export type DiagramPanel = 'source' | 'tables' | 'info' | 'export';
export interface DiagramLayout {
  positions: Record<string, { x: number; y: number }>;
  offsets: Record<string, { x: number; y: number }>;
  routes?: Record<string, { x: number; y: number }[]>;
  tableAppearance?: Record<string, { name?: string; color?: string }>;
  linkColors?: Record<string, string>;
  selectedLink?: string | null;
  panMode?: boolean;
  expanded: string[];
  zoomPercent: number;
  pan: { x: number; y: number };
}
export interface DiagramWindowState {
  profileId: string;
  connection?: OpenConnection;
  initialTables?: ObjectPath[];
  source: TreeNode | null;
  result: { objects: TableStructure[]; errors: string[] } | null;
  selected: string[];
  tableSearch?: string;
  panel: DiagramPanel | null;
  sidebarWidth: number;
  stopped: boolean;
  error: string;
  layout?: DiagramLayout;
}
