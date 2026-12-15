import { UiLabel, AppMessage } from './LocalizedText';
import { useEffect, useState } from 'react';
import type { TreeNode } from '@earthql/core';
import { api, errorInfo } from '../api';
import { useApp } from '../store';
import { ConfirmTarget, Modal, Spinner } from './common';

export function TableCopyDialog({ sourceId, nodes, onClose }: { sourceId: string; nodes: TreeNode[]; onClose(): void }) {
  const connections = useApp((state) => state.connections);
  const profiles = useApp((state) => state.profiles);
  const source = connections[sourceId];
  const sourceProfile = profiles.find(({ profile }) => profile.id === source?.profileId)?.profile;
  const sourceDatabase = nodes[0].path.database!;
  const tables = nodes.map((node) => node.name);
  const targets = Object.values(connections).filter((connection) =>
    connection.sessionId !== sourceId && connection.status === 'connected' && connection.capabilities.driver === 'mysql');
  const [targetId, setTargetId] = useState('');
  const [database, setDatabase] = useState('');
  const [databases, setDatabases] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'checking' | 'ready' | 'copying'>('idle');
  const [error, setError] = useState('');
  const target = targets.find((item) => item.sessionId === targetId);
  const targetProfile = profiles.find(({ profile }) => profile.id === target?.profileId)?.profile;
  const busy = phase === 'checking' || phase === 'copying';

  useEffect(() => {
    setPhase('idle');
    setDatabase('');
    setDatabases([]);
    setError('');
    setLoading(!!target);
    if (!target) return;
    let stale = false;
    const request = target.scope
      ? Promise.resolve([target.scope.name])
      : api.meta.children(target.sessionId, null).then((children) => children.filter(({ kind }) => kind === 'database').map(({ name }) => name));
    void request.then((names) => {
      if (stale) return;
      const available = names.filter((name) => name !== sourceDatabase || target.profileId !== source?.profileId);
      setDatabases(available);
      setDatabase(available.find((name) => name === target.defaultContext.database) ?? available[0] ?? '');
    }, (cause) => { if (!stale) setError(errorInfo(cause).message); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [source?.profileId, sourceDatabase, target]);

  async function submit() {
    if (!target || !database || loading || busy) return;
    const request = { sourceId, sourceDatabase, targetId, targetDatabase: database, tables };
    setError('');
    if (phase !== 'ready') {
      setPhase('checking');
      try { await api.tableCopy.check(request); setPhase('ready'); }
      catch (cause) { setError(errorInfo(cause).message); setPhase('idle'); }
      return;
    }
    setPhase('copying');
    try {
      const rows = await api.tableCopy.run(request);
      useApp.getState().toast('ok', `Copied ${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'} to ${targetProfile?.name ?? 'the destination connection'} · ${database}.`);
      onClose();
    } catch (cause) {
      setError(errorInfo(cause).message);
      setPhase('idle');
    }
  }

  return <Modal title="Copy to Connection" narrow onClose={() => { if (!busy) onClose(); }} footer={<>
    <button type="button" className="btn" disabled={busy} onClick={onClose}><UiLabel>Cancel</UiLabel></button>
    <button type="button" className="btn primary" disabled={!target || !database || loading || busy} onClick={() => void submit()}>
      {phase === 'ready' || phase === 'copying' ? 'Copy Rows' : 'Check Structures'}
    </button>
  </>}>
    <div className="muted">{sourceProfile?.name ?? 'Source'} · {sourceDatabase}</div>
    <div style={{ overflowWrap: 'anywhere', maxHeight: 100, overflowY: 'auto' }}>{tables.join(', ')}</div>
    <p><AppMessage id="tableCopyDialog.destinationTablesMustAlreadyExistWithTheSame" /></p>
    <label style={{ display: 'block', marginBottom: 8 }}>
      Destination connection
      <select className="select" style={{ display: 'block', width: '100%' }} value={targetId} disabled={busy}
        onChange={(event) => { setPhase('idle'); setTargetId(event.target.value); }}>
        <option value=""><UiLabel>Choose a connection</UiLabel></option>
        {targets.map((item) => {
          const profile = profiles.find(({ profile }) => profile.id === item.profileId)?.profile;
          return <option key={item.sessionId} value={item.sessionId}>
            {profile?.name ?? item.sessionId}{item.scope ? ` · ${item.scope.name}` : ''}{profile ? ` (${profile.env.name})` : ''}
          </option>;
        })}
      </select>
    </label>
    {targets.length === 0 && <p className="muted"><AppMessage id="tableCopyDialog.openAnotherMysqlConnectionToChooseADestination" /></p>}
    {target && <label style={{ display: 'block' }}>
      Destination database
      <select className="select" style={{ display: 'block', width: '100%' }} value={database} disabled={busy || loading || !databases.length}
        onChange={(event) => { setPhase('idle'); setError(''); setDatabase(event.target.value); }}>
        {!databases.length && <option value=""><UiLabel>{loading ? 'Loading…' : 'No destination databases'}</UiLabel></option>}
        {databases.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>}
    {(phase === 'ready' || phase === 'copying') && targetProfile &&
      <ConfirmTarget profile={targetProfile} action={`Insert rows into ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`} target={database} />}
    {busy && <p className="row" role="status"><Spinner /> <UiLabel>{phase === 'checking' ? 'Checking destination tables…' : 'Copying rows…'}</UiLabel></p>}
    {phase === 'ready' && <p role="status"><UiLabel>Structures match. Ready to copy rows.</UiLabel></p>}
    {error && <p role="alert" className="err"><UiLabel>{error}</UiLabel></p>}
  </Modal>;
}
