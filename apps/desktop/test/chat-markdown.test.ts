import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({
  pre: [] as unknown[],
  blocks: [] as { code: string; language?: string; onOpenSql?: (sql: string) => void }[],
}));

vi.mock('react-markdown', () => ({
  default: ({ components }: { components: { pre: ComponentType<{ node: unknown }> } }) => {
    captured.pre.push(components.pre);
    return createElement(components.pre, {
      node: { children: [{ type: 'element', tagName: 'code', properties: { className: ['language-sql'] },
        children: [{ type: 'text', value: 'select 1;\n' }] }] },
    });
  },
}));
vi.mock('../src/renderer/src/components/ChatCodeBlock', () => ({
  ChatCodeBlock: (props: { code: string; language?: string; onOpenSql?: (sql: string) => void }) => {
    captured.blocks.push(props);
    return null;
  },
}));

import { ChatMarkdown } from '../src/renderer/src/components/ChatMarkdown';

describe('chat Markdown code blocks', () => {
  it('keeps the code block mounted across updates and uses the latest SQL callback', () => {
    captured.pre.length = 0;
    captured.blocks.length = 0;
    const first = vi.fn();
    const second = vi.fn();
    renderToStaticMarkup(createElement(ChatMarkdown, { text: 'query', sql: { driver: 'postgres', open: first } }));
    renderToStaticMarkup(createElement(ChatMarkdown, { text: 'query', sql: { driver: 'postgres', open: second } }));

    expect(captured.pre[0]).toBe(captured.pre[1]);
    expect(captured.blocks[1]).toMatchObject({ code: 'select 1;', language: 'SQL' });
    captured.blocks[1].onOpenSql?.(captured.blocks[1].code);
    expect(second).toHaveBeenCalledWith('select 1;');
    expect(first).not.toHaveBeenCalled();
  });
});
