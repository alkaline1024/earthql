import { UiLabel } from './LocalizedText';
import { useEffect, useState } from 'react';
import { describePath } from '@earthql/core';
import type { GridHistoryEntry } from '../../../shared/api';
import { api, errorInfo } from '../api';
import { useApp } from '../store';
import { GridChangeList } from './GridChangeList';
import { Modal, Spinner } from './common';

export function GridHistory({ sessionId }: { sessionId: string }) {
  const revision = useApp((state) => state.gridHistoryVersion);
  const [entries, setEntries] = useState<GridHistoryEntry[]>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<GridHistoryEntry>();

  useEffect(() => {
    let active = true;
    api.history.grid(sessionId).then((history) => {
      if (!active) return;
      setEntries(history);
      setError(undefined);
    }).catch((failure) => {
      if (active) setError(errorInfo(failure).message);
    });
    return () => { active = false; };
  }, [sessionId, revision]);

  return <div className="scroll grow">
    {error ? <div className="tree-msg" role="alert"><UiLabel>Data Grid history could not be loaded.</UiLabel> {error}</div> :
      !entries ? <div className="tree-msg"><Spinner /></div> :
      !entries.length ? <div className="tree-msg">Saves from the Data Grid appear here. History is stored on this Mac.</div> :
      entries.map((entry) => {
        const target = describePath(entry.object);
        const { updates, inserts, deletes } = entry.changes;
        const counts = [
          updates.length && `${updates.length} updated`,
          inserts.length && `${inserts.length} inserted`,
          deletes?.length && `${deletes.length} deleted`,
        ].filter(Boolean).join(' · ');
        return <div className="hist-item" key={entry.id}>
          <div className="h-sql" title={target}>{target}</div>
          <div className="h-meta">
            <time dateTime={new Date(entry.savedAt).toISOString()}>{new Date(entry.savedAt).toLocaleString()}</time>
            <span className="spacer" />
            <button className="btn small ghost" onClick={() => setSelected(entry)}>Changes</button>
          </div>
          <div className="h-meta">{counts}</div>
        </div>;
      })}
    {selected && <Modal title={`Changes · ${describePath(selected.object)}`} onClose={() => setSelected(undefined)} footer={
      <button className="btn primary" autoFocus onClick={() => setSelected(undefined)}><UiLabel>Done</UiLabel></button>
    }>
      <GridChangeList changes={selected.changes} />
    </Modal>}
  </div>;
}
