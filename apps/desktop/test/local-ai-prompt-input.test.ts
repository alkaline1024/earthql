import { Children, isValidElement, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/app-language', async () => {
  const { formatAppMessage } = await import('../src/shared/ui-labels');
  return { useAppMessage: () => formatAppMessage.bind(null, 'en') };
});

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useId: () => 'prompt',
    useRef: () => ({ current: null }),
    useState: (initial: unknown) => [initial, vi.fn()],
    useMemo: (fn: () => unknown) => fn(),
    useEffect: () => {},
    useImperativeHandle: () => {},
  };
});

import { LocalAiPromptInput } from '../src/renderer/src/components/LocalAiPromptInput';
import { TextEditor } from '../src/renderer/src/components/TextEditor';
import type { EditorView } from '@codemirror/view';

describe('shared AI prompt keyboard', () => {
  it('submits on Enter but not on Shift+Enter, composition, modifiers or repeated keydown', () => {
    const root = LocalAiPromptInput({ value: 'select', label: 'Instructions', tables: [], incomplete: false,
      loading: false, onSearch: vi.fn(), onChange: vi.fn() });
    const input = Children.toArray(root.props.children).find((child) => isValidElement(child) && child.type === TextEditor) as ReactElement<{
      onKeyDown: (event: KeyboardEvent, view: EditorView) => boolean;
    }>;
    const submit = vi.fn();
    const preventDefault = vi.fn();
    const event = {
      key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false,
      isComposing: false, preventDefault,
    };
    const view = { contentDOM: { closest: () => ({ requestSubmit: submit }) } } as unknown as EditorView;
    const press = (overrides: Partial<typeof event>) => input.props.onKeyDown({ ...event, ...overrides } as KeyboardEvent, view);
    press({});
    expect(submit).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    press({ shiftKey: true });
    press({ isComposing: true });
    press({ metaKey: true });
    press({ repeat: true });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
