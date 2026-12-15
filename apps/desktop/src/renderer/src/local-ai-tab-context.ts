import type { TableStructure } from '@earthql/core';
import { AI_ATTACHMENT_LIMIT } from '../../shared/local-ai';
import type { Tab } from './store';

export function tabContext(tab: Tab, structure?: TableStructure): string {
  let content: string;
  if (tab.kind === 'sql') {
    content = tab.initialSql;
    if (!content.trim()) throw new Error('The SQL tab is empty.');
  } else if (tab.kind === 'table') {
    if (!structure) throw new Error('Table structure is unavailable.');
    if (structure.columnsStatus.state === 'denied' || structure.columnsStatus.state === 'unsupported') {
      throw new Error(structure.columnsStatus.message);
    }
    content = JSON.stringify({ object: tab.object, kind: structure.kind,
      columns: structure.columns, constraints: structure.constraints, constraintsStatus: structure.constraintsStatus });
  } else {
    content = JSON.stringify({ container: tab.container, draft: tab.draft ?? null });
  }
  if (content.length > AI_ATTACHMENT_LIMIT) throw new Error('Tab context exceeds 3,500 characters. Reduce it before attaching.');
  return content;
}
