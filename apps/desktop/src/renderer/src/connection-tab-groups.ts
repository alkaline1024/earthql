export interface ConnectionTabGroup {
  id: string;
  sessionIds: string[];
}

export type ConnectionDropZone = 'before' | 'group' | 'after';

export interface ConnectionBlock {
  groupId: string | null;
  ids: string[];
}

export function connectionTabGroup(groups: ConnectionTabGroup[], sessionId: string | null): ConnectionTabGroup | undefined {
  return sessionId === null ? undefined : groups.find(({ sessionIds }) => sessionIds.includes(sessionId));
}

export function parseConnectionTabGroups(value: unknown): ConnectionTabGroup[] {
  if (!Array.isArray(value)) return [];
  const groupIds = new Set<string>();
  const sessionIds = new Set<string>();
  const groups: ConnectionTabGroup[] = [];
  for (const group of value) {
    if (!group || typeof group.id !== 'string' || !group.id || groupIds.has(group.id) || !Array.isArray(group.sessionIds)) continue;
    const members = [...new Set<string>(group.sessionIds.filter((id: unknown): id is string =>
      typeof id === 'string' && !!id && !sessionIds.has(id)))];
    if (members.length < 2) continue;
    groupIds.add(group.id);
    members.forEach((id) => sessionIds.add(id));
    groups.push({ id: group.id, sessionIds: members });
  }
  return groups;
}

export function connectionBlocks(order: string[], groups: ConnectionTabGroup[]): ConnectionBlock[] {
  const remaining = new Set(order);
  return order.flatMap((id) => {
    if (!remaining.has(id)) return [];
    const group = connectionTabGroup(groups, id);
    const ids = group?.sessionIds.filter((member) => remaining.has(member)) ?? [id];
    ids.forEach((member) => remaining.delete(member));
    return [{ groupId: group?.id ?? null, ids }];
  });
}

export function separateConnections(groups: ConnectionTabGroup[], ids: string[]): ConnectionTabGroup[] {
  if (!ids.some((id) => connectionTabGroup(groups, id))) return groups;
  const removed = new Set(ids);
  return groups.map((group) => ({ ...group, sessionIds: group.sessionIds.filter((id) => !removed.has(id)) }))
    .filter((group) => group.sessionIds.length >= 2);
}

export function addConnectionsToGroup(groups: ConnectionTabGroup[], groupId: string, sessionIds: string[]): ConnectionTabGroup[] {
  const target = groups.find(({ id }) => id === groupId);
  if (!target) return groups;
  const added = [...new Set(sessionIds)].filter((id) => !target.sessionIds.includes(id));
  if (!added.length) return groups;
  return separateConnections(groups, added).map((group) => group.id === target.id
    ? { ...group, sessionIds: [...group.sessionIds, ...added] } : group);
}

export function connectionDropZone(top: number, height: number, pointerY: number): ConnectionDropZone {
  const ratio = (pointerY - top) / height;
  return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'group';
}

export function connectionDropIndicator(blocks: ConnectionBlock[], sourceIds: string[], targetId: string, zone: ConnectionDropZone): string {
  if (zone === 'group') return targetId;
  const block = blocks.find(({ ids }) => ids.includes(targetId));
  if (!block?.groupId || sourceIds.every((id) => block.ids.includes(id))) return targetId;
  return zone === 'before' ? block.ids[0] : block.ids.at(-1)!;
}

function insertRelative(order: string[], sourceIds: string[], anchor: string, after: boolean): string[] {
  const moving = new Set(sourceIds);
  const result = order.filter((id) => !moving.has(id));
  const index = result.indexOf(anchor);
  const insertion = index < 0 ? (after ? result.length : 0) : index + (after ? 1 : 0);
  result.splice(insertion, 0, ...sourceIds);
  return result;
}

export function canGroupConnections(groups: ConnectionTabGroup[], sessionIds: string[]): boolean {
  const group = connectionTabGroup(groups, sessionIds[0] ?? null);
  return sessionIds.length > 1 && (!group || sessionIds.some((id) => !group.sessionIds.includes(id)));
}

export function groupConnectionsInLayout(
  order: string[], groups: ConnectionTabGroup[], openIds: string[], sessionIds: string[], newGroupId: () => string,
): { order: string[]; groups: ConnectionTabGroup[] } | null {
  const visualOrder = connectionBlocks(order, groups).flatMap(({ ids }) => ids);
  const members = visualOrder.filter((id) => sessionIds.includes(id) && openIds.includes(id));
  if (!canGroupConnections(groups, members)) return null;
  const updated = [...separateConnections(groups, members), { id: newGroupId(), sessionIds: members }];
  return { order: connectionBlocks(visualOrder, updated).flatMap(({ ids }) => ids), groups: updated };
}

export function moveConnectionInLayout(
  order: string[], groups: ConnectionTabGroup[], openIds: string[], sourceIds: string | string[], targetId: string,
  zone: ConnectionDropZone, newGroupId: () => string, outsideGroup = false,
): { order: string[]; groups: ConnectionTabGroup[] } | null {
  if (!openIds.includes(targetId)) return null;
  const visualOrder = connectionBlocks(order, groups).flatMap(({ ids }) => ids);
  const requested = new Set(typeof sourceIds === 'string' ? [sourceIds] : sourceIds);
  const moved = visualOrder.filter((id) => requested.has(id) && openIds.includes(id));
  if (!moved.length) return null;
  const targetGroup = connectionTabGroup(groups, targetId);
  if (moved.includes(targetId) && (!outsideGroup || !targetGroup || zone === 'group' || moved.length > 1)) return null;
  const sameGroup = !!targetGroup && moved.every((id) => targetGroup.sessionIds.includes(id));

  if (zone === 'group') {
    if (sameGroup) return null;
    const added = moved.filter((id) => !targetGroup?.sessionIds.includes(id));
    const updated = separateConnections(groups, added);
    const group = { id: targetGroup?.id ?? newGroupId(),
      sessionIds: insertRelative(targetGroup?.sessionIds ?? [targetId], added, targetId, true) };
    return {
      order: insertRelative(visualOrder, added, targetId, true),
      groups: targetGroup ? updated.map((item) => item.id === group.id ? group : item) : [...updated, group],
    };
  }

  const after = zone === 'after';
  if (targetGroup && sameGroup && !outsideGroup) {
    return {
      order: insertRelative(visualOrder, moved, targetId, after),
      groups: groups.map((group) => group.id === targetGroup.id
        ? { ...group, sessionIds: insertRelative(group.sessionIds, moved, targetId, after) } : group),
    };
  }

  const otherMembers = targetGroup?.sessionIds.filter((id) => !moved.includes(id) && visualOrder.includes(id)) ?? [targetId];
  const anchor = after ? otherMembers.at(-1) ?? targetId : otherMembers[0] ?? targetId;
  return { order: insertRelative(visualOrder, moved, anchor, after), groups: separateConnections(groups, moved) };
}

export function moveConnectionBlock(
  order: string[], groups: ConnectionTabGroup[], sourceGroupId: string, targetId: string, after: boolean,
): string[] | null {
  const blocks = connectionBlocks(order, groups);
  const source = blocks.find(({ groupId }) => groupId === sourceGroupId);
  const target = blocks.find(({ ids }) => ids.includes(targetId));
  if (!source || !target || source === target) return null;
  const remaining = blocks.filter((block) => block !== source);
  remaining.splice(remaining.indexOf(target) + (after ? 1 : 0), 0, source);
  return remaining.flatMap(({ ids }) => ids);
}
