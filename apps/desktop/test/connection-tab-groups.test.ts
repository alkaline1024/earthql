import { describe, expect, it } from 'vitest';
import { addConnectionsToGroup, connectionBlocks, connectionDropIndicator, connectionDropZone, groupConnectionsInLayout, moveConnectionBlock, moveConnectionInLayout, parseConnectionTabGroups } from '../src/renderer/src/connection-tab-groups';

const order = ['postgres', 'mysql', 'mssql', 'databricks'];
const groups = [
  { id: 'one', sessionIds: ['postgres', 'mysql'] },
  { id: 'two', sessionIds: ['mssql', 'databricks'] },
];
const newId = () => 'created';

describe('connection sidebar drag and drop', () => {
  it('uses the middle of a row to group and the edges to reorder', () => {
    expect([10, 23, 40, 58, 70].map((y) => connectionDropZone(10, 60, y)))
      .toEqual(['before', 'before', 'group', 'after', 'after']);
    expect(moveConnectionInLayout(order, [], order, 'mysql', 'postgres', 'group', newId)).toEqual({
      order, groups: [{ id: 'created', sessionIds: ['postgres', 'mysql'] }],
    });
    expect(moveConnectionInLayout(order, [], order, 'mysql', 'postgres', 'before', newId)).toEqual({
      order: ['mysql', 'postgres', 'mssql', 'databricks'], groups: [],
    });
  });

  it('moves a connection between groups without moving the other members', () => {
    expect(moveConnectionInLayout(order, groups, order, 'mysql', 'databricks', 'group', newId)).toEqual({
      order: ['postgres', 'mssql', 'databricks', 'mysql'],
      groups: [{ id: 'two', sessionIds: ['mssql', 'databricks', 'mysql'] }],
    });
  });

  it('reorders within a group and places unrelated connections beside a group', () => {
    expect(moveConnectionInLayout(order, groups, order, 'mysql', 'postgres', 'before', newId)).toEqual({
      order: ['mysql', 'postgres', 'mssql', 'databricks'],
      groups: [{ id: 'one', sessionIds: ['mysql', 'postgres'] }, groups[1]],
    });
    expect(moveConnectionInLayout(order, [groups[1]], order, 'mysql', 'mssql', 'after', newId)).toEqual({
      order: ['postgres', 'mssql', 'databricks', 'mysql'], groups: [groups[1]],
    });
    expect(connectionDropIndicator(connectionBlocks(order, groups), ['mysql'], 'mssql', 'after')).toBe('databricks');
  });

  it('groups a selection in sidebar order, leaving unselected connections out', () => {
    expect(groupConnectionsInLayout(order, groups, order, ['databricks', 'postgres'], newId)).toEqual({
      order: ['postgres', 'databricks', 'mysql', 'mssql'],
      groups: [{ id: 'created', sessionIds: ['postgres', 'databricks'] }],
    });
    expect(groupConnectionsInLayout(order, groups, order, ['mysql', 'postgres'], newId)).toBeNull();
  });

  it('drops selected connections together into an existing group or beside it', () => {
    const targetGroups = [groups[1]];
    expect(moveConnectionInLayout(order, targetGroups, order, ['mysql', 'postgres'], 'mssql', 'group', newId)).toEqual({
      order: ['mssql', 'postgres', 'mysql', 'databricks'],
      groups: [{ id: 'two', sessionIds: ['mssql', 'postgres', 'mysql', 'databricks'] }],
    });
    expect(moveConnectionInLayout(order, targetGroups, order, ['mysql', 'postgres'], 'mssql', 'after', newId)).toEqual({
      order: ['mssql', 'databricks', 'postgres', 'mysql'], groups: targetGroups,
    });
    expect(moveConnectionInLayout(order, targetGroups, order, ['mysql', 'postgres'], 'mysql', 'group', newId)).toBeNull();
  });

  it('ungroups a member dropped in the gap outside its group', () => {
    expect(moveConnectionInLayout(order, groups, order, 'postgres', 'postgres', 'after', newId, true)).toEqual({
      order: ['mysql', 'postgres', 'mssql', 'databricks'], groups: [groups[1]],
    });
  });

  it('renders members as a block even if the saved order is interleaved', () => {
    expect(connectionBlocks(['postgres', 'mssql', 'mysql', 'databricks'], groups)).toEqual([
      { groupId: 'one', ids: ['postgres', 'mysql'] }, { groupId: 'two', ids: ['mssql', 'databricks'] },
    ]);
  });

  it('moves a group as a block beside another group or a standalone connection', () => {
    const withStandalone = [...order, 'standalone'];
    expect(moveConnectionBlock(withStandalone, groups, 'one', 'databricks', true))
      .toEqual(['mssql', 'databricks', 'postgres', 'mysql', 'standalone']);
    expect(moveConnectionBlock(withStandalone, groups, 'one', 'standalone', true))
      .toEqual(['mssql', 'databricks', 'standalone', 'postgres', 'mysql']);
    expect(moveConnectionBlock(order, groups, 'one', 'mysql', false)).toBeNull();
  });

  it('adds only the supplied connections and leaves closed members in their existing groups', () => {
    const withClosed = [...groups, { id: 'three', sessionIds: ['closed-a', 'open-a', 'closed-b'] }];
    expect(addConnectionsToGroup(withClosed, 'one', ['mysql', 'standalone', 'open-a', 'standalone'])).toEqual([
      { id: 'one', sessionIds: ['postgres', 'mysql', 'standalone', 'open-a'] },
      groups[1], { id: 'three', sessionIds: ['closed-a', 'closed-b'] },
    ]);
    expect(addConnectionsToGroup(groups, 'one', ['mysql', 'postgres'])).toBe(groups);
    expect(addConnectionsToGroup(groups, 'missing', ['mysql'])).toBe(groups);
  });

  it('accepts old named groups and ignores duplicates, invalid IDs and singletons', () => {
    const stored = [{ ...groups[0], name: 'Old group' }, { ...groups[1], sessionIds: ['postgres', 'mssql', 7] }, groups[1], null];
    expect(parseConnectionTabGroups(stored)).toEqual(groups);
    expect(moveConnectionInLayout(order, groups, order, 'postgres', 'postgres', 'group', newId)).toBeNull();
  });
});
