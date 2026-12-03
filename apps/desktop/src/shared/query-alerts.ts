import type { ConnectionProfile, QueryAlertLevel } from '@earthql/core';

export function isQueryAlertLevel(value: unknown): value is QueryAlertLevel {
  return value === 'none' || value === 'writes' || value === 'all';
}

export function queryAlertLevel(profile: Pick<ConnectionProfile, 'env' | 'queryAlertLevel'>): QueryAlertLevel {
  if (isQueryAlertLevel(profile.queryAlertLevel)) return profile.queryAlertLevel;
  return /prod/i.test(profile.env.name) ? 'all' : 'none';
}
