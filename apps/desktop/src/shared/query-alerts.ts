import type { ConnectionProfile, QueryAlertLevel } from '@earthql/core';

export const QUERY_ALERT_OPTIONS = [
  { value: 'none', label: 'No alerts' },
  { value: 'writes', label: 'Alert on CREATE, INSERT, UPDATE and DELETE' },
  { value: 'all', label: 'Alert on all queries' },
] as const satisfies readonly { value: QueryAlertLevel; label: string }[];

export function isQueryAlertLevel(value: unknown): value is QueryAlertLevel {
  return value === 'none' || value === 'writes' || value === 'all';
}

export function queryAlertLevel(profile: Pick<ConnectionProfile, 'env' | 'queryAlertLevel'>): QueryAlertLevel {
  if (isQueryAlertLevel(profile.queryAlertLevel)) return profile.queryAlertLevel;
  return /prod/i.test(profile.env.name) ? 'all' : 'none';
}
