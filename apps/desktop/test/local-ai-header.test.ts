import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { LocalAiChat, LocalAiSettings } from '../src/renderer/src/components/LocalAi';
import { useApp } from '../src/renderer/src/store';

vi.mock('../src/renderer/src/api', () => ({
  api: {}, uid: () => 'fixture-id', errorInfo: vi.fn(), onMenuCommand: () => () => undefined,
}));

const chatProps = {
  id: 'ai', open: true, active: true, sqlPaneId: 'sql',
  onToggleExpanded: vi.fn(), onOpenConnections: vi.fn(), driver: 'mysql' as const,
  profileId: '', context: {}, contextLabel: '', schema: null,
  loadTableColumns: async () => [], onOpenSql: vi.fn(), onClose: vi.fn(),
  attaching: false, onAttach: vi.fn(), onRemoveAttachment: vi.fn(), connected: false,
};

it('shows Connections before New chat only in expanded AI mode', () => {
  const expanded = renderToStaticMarkup(createElement(LocalAiChat, { ...chatProps, expanded: true }));
  const connections = expanded.indexOf('> Connections</button>');
  const divider = expanded.indexOf('class="local-ai-chat-header-divider"');
  const newChat = expanded.indexOf('aria-label="New chat"');
  expect(connections).toBeGreaterThan(-1);
  expect(divider).toBeGreaterThan(connections);
  expect(newChat).toBeGreaterThan(divider);
  expect(renderToStaticMarkup(createElement(LocalAiChat, { ...chatProps, expanded: false })))
    .not.toContain('> Connections</button>');
});

it('shows the selected response language in a dropdown next to the table mention button', () => {
  const html = renderToStaticMarkup(createElement(LocalAiChat, { ...chatProps, expanded: false }));
  expect(html).toMatch(/>@<\/button><div class="workspace-control no-drag"><button[^>]*class="btn small ghost workspace-launcher"/);
  expect(html).toMatch(/aria-label="Response language · Auto"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"><span>Auto<\/span>/);
});

it('lists every model, the unified memory guidance and both response languages in Local AI settings', () => {
  const html = renderToStaticMarkup(createElement(LocalAiSettings));
  for (const label of ['Qwen2.5-Coder 1.5B', 'Qwen3 4B', 'Gemma 4 E4B', 'Gemma 4 12B', 'Ministral 3 8B Instruct',
    'Recommended unified memory', 'Response language', 'ไทย', 'English']) {
    expect(html).toContain(label);
  }
  for (const value of ['auto', 'th', 'en']) {
    expect(html).toMatch(new RegExp('type="radio"[^>]*value="' + value + '"'));
  }
});

it('toggles AI in the workspace and opens it when returning from Connections', () => {
  useApp.setState({ screen: 'workspace', aiSidebarOpen: false });
  useApp.getState().toggleAiSidebar();
  expect(useApp.getState().aiSidebarOpen).toBe(true);
  useApp.getState().toggleAiSidebar();
  expect(useApp.getState().aiSidebarOpen).toBe(false);
  useApp.setState({ screen: 'connections', aiSidebarOpen: true });
  useApp.getState().toggleAiSidebar();
  expect(useApp.getState()).toMatchObject({ screen: 'workspace', aiSidebarOpen: true });
});
