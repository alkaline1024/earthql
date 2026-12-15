import { UiLabel } from './LocalizedText';
import { useEffect, useState } from 'react';
import type { DiagramWindowState } from '../../../shared/diagram-window';
import { api, errorInfo } from '../api';
import { useApp } from '../store';
import { SchemaTools } from './SchemaTools';

export function DiagramWindow() {
  const [state, setState] = useState<DiagramWindowState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void api.diagramWindowState().then((value) => {
      if (value.connection) useApp.setState({ connections: { [value.profileId]: { ...value.connection, status: 'connected' } } });
      setState(value);
    }).catch((failure) => setError(`Could not load diagram: ${errorInfo(failure).message}`));
  }, []);
  useEffect(() => {
    if (state) void api.diagramWindowReady().catch((failure) => setError(`Could not open diagram: ${errorInfo(failure).message}`));
  }, [state]);

  if (error) return <div className="err" role="alert"><UiLabel>{error}</UiLabel></div>;
  if (!state) return <div>Opening diagram…</div>;
  return <SchemaTools profileId={state.profileId} initialTables={state.initialTables} restored={state}
    onClose={() => { void api.closeDiagramWindow().catch((failure) => setError(`Could not close diagram: ${errorInfo(failure).message}`)); }} />;
}
