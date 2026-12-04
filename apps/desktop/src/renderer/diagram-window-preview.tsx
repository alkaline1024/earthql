import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './src/styles.css';

const driver = new URLSearchParams(location.search).get('driver') ?? 'postgres';
const catalog = driver === 'databricks';
const schemas = driver !== 'mysql';
const object = catalog ? { catalog: 'db', schema: 'sales', name: 'orders' } :
  schemas ? { database: 'db', schema: 'sales', name: 'orders' } : { database: 'db', name: 'orders' };
const structure = { object, kind: 'table', columns: [{ name: 'id', ordinal: 1, type: 'integer', nullable: false, defaultValue: null, isPrimaryKey: true, kind: 'number' }], columnsStatus: { state: 'ok' }, indexes: [], indexesStatus: { state: 'empty' }, constraints: [], constraintsStatus: { state: 'empty' } };
window.earthqlBridge = {
  platform: 'darwin',
  on: () => () => {},
  invoke: async (channel: string, ...args: unknown[]) => {
    let value: unknown;
    if (channel === 'meta:children') {
      const parent = args[1] as { kind: string } | null;
      value = !parent ? [{ kind: catalog ? 'catalog' : 'database', name: 'db', path: {}, hasChildren: true }] :
        schemas && parent.kind !== 'schema' ? [{ kind: 'schema', name: 'sales', path: catalog ? { catalog: 'db' } : { database: 'db' }, hasChildren: true }] :
          [{ kind: 'table', name: 'orders', path: object, hasChildren: false }];
    } else if (channel === 'meta:structure') {
      sessionStorage.setItem('scans', String(Number(sessionStorage.getItem('scans') ?? 0) + 1));
      value = structure;
    } else if (channel === 'diagram:openWindow') {
      if (sessionStorage.getItem('failOpen')) return { ok: false, error: { category: 'unknown', message: 'Window failed' } };
      sessionStorage.setItem('diagram', JSON.stringify(args[0]));
    } else if (channel === 'diagram:windowState') {
      value = JSON.parse(sessionStorage.getItem('diagram') ?? 'null');
    } else if (channel === 'diagram:savePng') {
      value = { status: 'ok', path: '/mock/diagram.png' };
    } else if (channel !== 'diagram:windowReady' && channel !== 'diagram:closeWindow') {
      throw new Error(`Unexpected call: ${channel}`);
    }
    return { ok: true, value };
  },
} as typeof window.earthqlBridge;
const { SchemaTools } = await import('./src/components/SchemaTools');
const { DiagramWindow } = await import('./src/components/DiagramWindow');
const { useApp } = await import('./src/store');
useApp.setState({ connections: { fixture: { sessionId: 'fixture', profileId: 'fixture', capabilities: { hierarchy: schemas ? ['database', 'schema', 'table'] : ['database', 'table'] }, defaultContext: {}, status: 'connected' } } } as never);
function Preview() {
  const [open, setOpen] = useState(true);
  return open ? <SchemaTools profileId="fixture" onClose={() => setOpen(false)} /> : <div id="main-restored">Main window available</div>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).get('window') === 'diagram' ? <DiagramWindow /> : <Preview />);
