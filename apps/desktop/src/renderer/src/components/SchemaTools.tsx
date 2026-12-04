import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { describePath, type ObjectPath, type TreeNode } from '@earthql/core';
import { api, errorInfo } from '../api';
import { diagramPng } from '../er-diagram-export';
import { readSchema, schemaDiagram, schemaObjectKey, type SchemaSnapshot } from '../schema-tools';
import { tableGroupContainer, tableGroupParent } from '../table-groups';
import { useApp } from '../store';
import { Modal, Spinner } from './common';
import { DiagramSidebar, ErDiagram, type DiagramPanel } from './ErDiagram';
import { ContextMenuIcon } from './ContextMenuItem';
import { ObjectIcon } from './ObjectIcon';
import type { DiagramLayout, DiagramWindowState } from '../../../shared/diagram-window';
import { treeNodeKey } from '../tree-selection';

function SchemaPicker({ profileId, label, onChange, disabled, initialSource }: { profileId: string; label: string; onChange(node: TreeNode | null): void; disabled: boolean; initialSource?: TreeNode | null }) {
  const connection = useApp((state) => state.connections[profileId]);
  const [roots, setRoots] = useState<TreeNode[]>([]);
  const [rootIndex, setRootIndex] = useState(0);
  const [schemas, setSchemas] = useState<TreeNode[]>([]);
  const [schemaIndex, setSchemaIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const initial = useRef(initialSource);
  const root = roots[rootIndex];
  const hasSchemas = connection?.capabilities.hierarchy.includes('schema') ?? false;

  useEffect(() => {
    let active = true;
    setRoots([]); setSchemas([]); setRootIndex(0); setSchemaIndex(0); setError(''); setLoading(true); onChange(null);
    api.meta.children(profileId, null).then((nodes) => {
      if (!active) return;
      const scope = connection?.scope;
      const available = nodes.filter((node) => node.hasChildren && (!scope || (node.kind === scope.kind && node.name === scope.name)));
      const index = initial.current ? available.findIndex((node) =>
        node.kind === initial.current?.kind ? node.name === initial.current.name :
          (node.kind === 'database' || node.kind === 'catalog') && node.name === initial.current?.path[node.kind]) : -1;
      setRootIndex(Math.max(0, index));
      setRoots(available);
    }).catch((failure) => { if (active) setError(errorInfo(failure).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [profileId, connection?.scope, onChange]);

  useEffect(() => {
    let active = true;
    setSchemas([]); setSchemaIndex(0); onChange(null);
    if (!root || !hasSchemas) { if (root) onChange(root); return; }
    setLoading(true); setError('');
    api.meta.children(profileId, root).then((nodes) => {
      if (active) {
        const available = nodes.filter((node) => node.kind === 'schema' && node.hasChildren);
        const index = initial.current?.kind === 'schema' ? available.findIndex((node) => node.name === initial.current?.name) : -1;
        setSchemaIndex(Math.max(0, index));
        setSchemas(available);
        initial.current = null;
      }
    }).catch((failure) => { if (active) setError(errorInfo(failure).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [profileId, root, hasSchemas, onChange]);
  useEffect(() => { if (hasSchemas) onChange(schemas[schemaIndex] ?? null); }, [schemas, schemaIndex, hasSchemas, onChange]);

  return <fieldset className="er-diagram-fields">
    <legend>{label}</legend>
    <label>Database or catalog <select className="select" value={root ? String(rootIndex) : ''} disabled={disabled || loading || !roots.length}
      onChange={(event) => setRootIndex(Number(event.target.value))}>
      {!roots.length && <option value="">None available</option>}
      {roots.map((node, index) => <option value={index} key={JSON.stringify([node.kind, node.path, node.name])}>{node.name}</option>)}
    </select></label>
    {hasSchemas && <label>Schema <select className="select" value={schemas[schemaIndex] ? String(schemaIndex) : ''} disabled={disabled || loading || !schemas.length}
      onChange={(event) => setSchemaIndex(Number(event.target.value))}>
      {!schemas.length && <option value="">None available</option>}
      {schemas.map((node, index) => <option value={index} key={JSON.stringify([node.path, node.name])}>{node.name}</option>)}
    </select></label>}
    {loading && <span><Spinner /> Loading locations…</span>}
    {error && <span className="err" role="alert">{error}</span>}
  </fieldset>;
}

export function SchemaTools({ profileId, initialTables, onClose, restored }: { profileId: string; initialTables?: ObjectPath[]; onClose(): void; restored?: DiagramWindowState }) {
  const connection = useApp((state) => state.connections[profileId]);
  const [source, setSource] = useState<TreeNode | null>(restored?.source ?? null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(restored?.stopped ?? false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState(restored?.error ?? '');
  const [result, setResult] = useState<SchemaSnapshot | null>(restored?.result ?? null);
  const [selected, setSelected] = useState<Set<string>>(new Set(restored?.selected));
  const [tableSearch, setTableSearch] = useState(restored?.tableSearch ?? '');
  const [fullscreen, setFullscreen] = useState(true);
  const [panel, setPanel] = useState<DiagramPanel | null>(restored ? restored.panel : 'source');
  const [sidebarWidth, setSidebarWidth] = useState(restored?.sidebarWidth ?? 320);
  const [detaching, setDetaching] = useState(false);
  const [detachError, setDetachError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportPath, setExportPath] = useState('');
  const svg = useRef<SVGSVGElement>(null);
  const diagramContent = useRef<SVGGElement>(null);
  const layout = useRef<DiagramLayout | null>(null);
  const initialLayout = useRef(restored?.layout);
  const sidebar = useRef<HTMLDivElement>(null);
  const sidebarId = useId();
  const resizing = useRef<{ x: number; width: number; pointer: number } | null>(null);
  const request = useRef(0);
  const restoringSource = useRef(!!restored?.source);
  const firstSource = useRef(true);
  const changeSource = useCallback((next: TreeNode | null) => {
    if (restoringSource.current && !next) return;
    restoringSource.current = false;
    setSource((current) => current && next && current.name === next.name && treeNodeKey(current) === treeNodeKey(next) ? current : next);
  }, []);
  useEffect(() => () => { request.current += 1; }, []);
  useEffect(() => {
    if (firstSource.current) { firstSource.current = false; return; }
    initialLayout.current = undefined;
    setResult(null); setStopped(false);
  }, [source]);
  useEffect(() => {
    if (restored || !initialTables?.length) return;
    const parents = [...new Set(initialTables.map(tableGroupContainer))].map(tableGroupParent);
    void run(parents, initialTables);
  }, []);

  async function run(parents: (TreeNode | null)[], initial?: ObjectPath[]) {
    const current = ++request.current;
    initialLayout.current = undefined;
    setBusy(true); setStopped(false); setResult(null); setError(''); setExportError(''); setExportPath('');
    try {
      const snapshot: SchemaSnapshot = { objects: [], errors: [] };
      for (const [index, parent] of parents.entries()) {
        setProgress(`Reading location ${index + 1} / ${parents.length}…`);
        let part: SchemaSnapshot;
        try {
          part = await readSchema({
            parent,
            children: (node) => api.meta.children(profileId, node),
            structure: (path) => api.meta.structure(profileId, path, true),
            errorMessage: (failure) => errorInfo(failure).message,
            cancelled: () => request.current !== current,
            progress: (done, total) => { if (request.current === current) setProgress(`Location ${index + 1} / ${parents.length}: ${done} / ${total}`); },
          });
        } catch (failure) {
          if (request.current !== current) return;
          snapshot.errors.push(`${parent ? describePath({ ...parent.path, name: parent.name }) : 'Root'}: ${errorInfo(failure).message}`);
          continue;
        }
        if (request.current !== current) return;
        snapshot.objects.push(...part.objects);
        snapshot.errors.push(...part.errors);
      }
      if (request.current === current) {
        const available = new Set(snapshot.objects.filter((object) => object.kind === 'table').map((object) => schemaObjectKey(object.object)));
        if (initial) {
          for (const path of initial) {
            if (!available.has(schemaObjectKey(path))) snapshot.errors.push(`${describePath(path)}: selected table metadata was not available.`);
          }
        }
        setSelected(initial ? new Set(initial.map(schemaObjectKey).filter((key) => available.has(key))) : available);
        setResult(snapshot);
        setPanel((currentPanel) => currentPanel === 'source' ? 'tables' : currentPanel);
      }
    } catch (failure) {
      if (request.current === current) setError(errorInfo(failure).message);
    } finally { if (request.current === current) setBusy(false); }
  }

  async function exportPng() {
    if (!svg.current || !diagramContent.current || exporting) return;
    setExporting(true);
    setExportError('');
    setExportPath('');
    try {
      const saved = await api.saveDiagramPng(await diagramPng(svg.current, diagramContent.current));
      if (saved.status === 'ok') setExportPath(saved.path);
    } catch (failure) {
      setExportError(`Export failed: ${errorInfo(failure).message}`);
    } finally {
      setExporting(false);
    }
  }
  async function openExport(action: 'file' | 'folder') {
    if (!exportPath) return;
    setExportError('');
    try {
      if (action === 'file') await api.openDiagramPng(exportPath);
      else await api.revealFile(exportPath);
    } catch (failure) {
      setExportError(`Could not open ${action}: ${errorInfo(failure).message}`);
    }
  }
  async function detach() {
    if (busy || detaching || exporting) return;
    setDetaching(true);
    setDetachError('');
    try {
      await api.openDiagramWindow({ profileId, connection, initialTables, source, result, selected: [...selected], tableSearch, panel,
        sidebarWidth, stopped, error, layout: layout.current ?? undefined });
      onClose();
    } catch (failure) {
      setDetachError(`Could not open diagram window: ${errorInfo(failure).message}`);
      setDetaching(false);
    }
  }
  const diagram = result && (panel === 'info' || panel === 'export') ? schemaDiagram(result, selected) : null;
  const tables = result?.objects.filter((object) => object.kind === 'table') ?? [];
  const search = tableSearch.trim().toLocaleLowerCase();
  const matchingTables = tables.filter((object) => describePath(object.object).toLocaleLowerCase().includes(search));
  const sourceStatus = busy ? 'Scanning' : result?.errors.length ? `${result.errors.length} warnings` : error ? 'Error' : '';
  function togglePanel(next: DiagramPanel) {
    setPanel((current) => current === next ? null : next);
  }

  const dialog = <Modal title="ER diagram" onClose={onClose} className={`er-diagram-modal${fullscreen ? ' er-diagram-fullscreen' : ''}`}
    headExtra={!restored && <><button type="button" className="btn ghost icon no-drag" aria-label="Open diagram in separate window" title="Open diagram in separate window"
      disabled={busy || exporting || detaching} onClick={() => void detach()}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M13 5H5v14h14v-8M14 4h6v6m0-6-9 9" />
      </svg>
    </button><button type="button" className="btn ghost icon no-drag er-diagram-fullscreen-toggle" aria-label={fullscreen ? 'Exit full window' : 'Expand to full window'}
      title={fullscreen ? 'Exit full window' : 'Expand to full window'} aria-pressed={fullscreen} onClick={() => setFullscreen((value) => !value)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={fullscreen ? 'M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5' : 'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5'} />
      </svg>
    </button></>}>
    <div className="er-diagram-content" inert={detaching}>
      {detachError && <div className="err er-diagram-detach-error" role="alert">{detachError}</div>}
      <nav className="er-diagram-menu" aria-label="Diagram menus">
        <button type="button" className="btn ghost icon" aria-label={`Source & scan${sourceStatus ? ` · ${sourceStatus}` : ''}`}
          title={`Source & scan${sourceStatus ? ` · ${sourceStatus}` : ''}`} aria-pressed={panel === 'source'} aria-expanded={panel === 'source'} aria-controls={sidebarId} onClick={() => togglePanel('source')}>
          <ObjectIcon kind="database" />{sourceStatus && <span className={`er-diagram-menu-status${busy ? ' scanning' : ''}`} aria-hidden="true" />}
        </button>
        <button type="button" className="btn ghost icon" disabled={!result} aria-label="Tables" title={result ? `Tables · ${selected.size} selected` : 'Tables'}
          aria-pressed={panel === 'tables'} aria-expanded={panel === 'tables'} aria-controls={sidebarId} onClick={() => togglePanel('tables')}><ObjectIcon kind="table" /></button>
        <button type="button" className="btn ghost icon" disabled={!result} aria-label="Diagram information" title="Diagram information"
          aria-pressed={panel === 'info'} aria-expanded={panel === 'info'} aria-controls={sidebarId} onClick={() => togglePanel('info')}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" />
          </svg>
        </button>
        <button type="button" className="btn ghost icon" disabled={!result} aria-label="Export" title="Export"
          aria-pressed={panel === 'export'} aria-expanded={panel === 'export'} aria-controls={sidebarId} onClick={() => togglePanel('export')}><ContextMenuIcon name="export" /></button>
      </nav>
      <div id={sidebarId} className="er-diagram-sidebar-shell" ref={sidebar} hidden={panel === null} style={{ width: sidebarWidth }}>
      <DiagramSidebar title="Source & scan" hidden={panel !== 'source'} onClose={() => setPanel(null)}>
        {!initialTables && <SchemaPicker profileId={profileId} label="Source" onChange={changeSource} disabled={busy} initialSource={restored?.source} />}
        <p className="muted">Reads metadata for every table and view in {initialTables ? 'the selected tables’ locations' : 'the selected schema'} to find incoming relationships. Large schemas may take time.</p>
        {busy ? <div className="er-diagram-scan-progress"><span><Spinner /> {progress}</span><button className="btn" onClick={() => { request.current += 1; setBusy(false); setStopped(true); }}>Stop</button></div>
          : <button className="btn primary" disabled={!initialTables && !source} onClick={() => {
            if (initialTables) void run([...new Set(initialTables.map(tableGroupContainer))].map(tableGroupParent), initialTables);
            else if (source) void run([source]);
          }}>Build diagram</button>}
        {stopped && <p className="muted">Scan stopped; no results were saved.</p>}
        {error && <p className="err" role="alert">{error}</p>}
        {!!result?.errors.length && <details className="er-diagram-warnings">
          <summary>Incomplete metadata ({result.errors.length})</summary>
          {result.errors.map((item, index) => <div className="err" key={index}>{item}</div>)}
        </details>}
      </DiagramSidebar>
      {result && <DiagramSidebar title="Tables" hidden={panel !== 'tables'} onClose={() => setPanel(null)}>
        <p className="muted">{selected.size} selected · Select tables to show their direct relationships.</p>
        <input type="search" className="input er-diagram-table-search" aria-label="Search tables" placeholder="Search tables…"
          value={tableSearch} onChange={(event) => setTableSearch(event.target.value)} />
        <div className="row er-diagram-selection-actions">
          <button type="button" className="btn small" onClick={() => setSelected(new Set(tables.map((object) => schemaObjectKey(object.object))))}>Select all</button>
          <button type="button" className="btn small" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
        {search && <p className="muted">Select all and Clear apply to all tables.</p>}
        {matchingTables.length ? (
        <div className="er-diagram-table-list">
          {matchingTables.map((object) => {
            const key = schemaObjectKey(object.object);
            return <label key={key}>
              <input type="checkbox" checked={selected.has(key)} onChange={(event) => {
                const checked = event.target.checked;
                setSelected((current) => {
                  const next = new Set(current);
                  if (checked) next.add(key); else next.delete(key);
                  return next;
                });
              }} /> <span>{describePath(object.object)}</span>
            </label>;
          })}
        </div>
        ) : <p className="muted">{search ? 'No tables match your search.' : 'No tables found.'}</p>}
      </DiagramSidebar>}
      {panel === 'info' && diagram && <DiagramSidebar title="Diagram information" onClose={() => setPanel(null)}>
        <p className="muted">Drag table headers to arrange them. Select a relationship, then drag its points or lines to adjust it. Drag or scroll the canvas to pan.</p>
        <p className="muted">Arrows point to referenced tables. “ref” marks columns inferred from relationship metadata.</p>
        <section className="er-diagram-relationships">
          <h4>Relationships ({diagram.edges.length})</h4>
          {diagram.edges.length ? diagram.edges.map((edge) => <div key={edge.key}>{edge.label}</div>) : <p className="muted">No direct foreign-key relationships found.</p>}
        </section>
      </DiagramSidebar>}
      {panel === 'export' && <DiagramSidebar title="Export diagram" onClose={() => setPanel(null)}>
        <p className="muted">Save the entire diagram as an image, including tables outside the visible canvas.</p>
        <button type="button" className="btn primary" disabled={!diagram?.nodes.length || exporting} onClick={() => void exportPng()}>{exporting ? 'Exporting…' : 'Export as PNG…'}</button>
        {exportError && <p className="err" role="alert">{exportError}</p>}
        {exportPath && <>
          <p className="muted" role="status">Saved to {exportPath}</p>
          <div className="row er-diagram-export-actions">
            <button type="button" className="btn small" onClick={() => void openExport('file')}>Open File</button>
            <button type="button" className="btn small" onClick={() => void openExport('folder')}>Open in Folder</button>
          </div>
        </>}
      </DiagramSidebar>}
      <div className="er-diagram-resize-handle" role="separator" aria-label="Resize diagram sidebar" aria-orientation="vertical"
        onPointerDown={(event) => {
          if (event.button !== 0 || !sidebar.current) return;
          event.preventDefault();
          resizing.current = { x: event.clientX, width: sidebar.current.getBoundingClientRect().width, pointer: event.pointerId };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const drag = resizing.current;
          if (!drag || drag.pointer !== event.pointerId) return;
          setSidebarWidth(Math.max(220, Math.min(640, drag.width + event.clientX - drag.x)));
        }}
        onPointerUp={(event) => {
          if (resizing.current?.pointer !== event.pointerId) return;
          resizing.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { resizing.current = null; }}
        onLostPointerCapture={() => { resizing.current = null; }} />
      </div>
      <div className="er-diagram-canvas">
        {result ? <ErDiagram snapshot={result} selected={selected} svg={svg} content={diagramContent} initialLayout={initialLayout.current} layoutRef={layout} /> : <div className="er-diagram-empty">{busy ? 'Reading schema metadata…' : 'Build a diagram to get started.'}</div>}
      </div>
    </div>
  </Modal>;
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}
