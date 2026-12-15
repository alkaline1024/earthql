import { Children, isValidElement, type KeyboardEvent, type ReactElement } from 'react';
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

describe('shared AI prompt keyboard', () => {
  it('submits on Enter but not on Shift+Enter, composition, modifiers or repeated keydown', () => {
    const root = LocalAiPromptInput({ value: 'select', label: 'Instructions', tables: [], incomplete: false,
      loading: false, onSearch: vi.fn(), onChange: vi.fn() });
    const input = Children.toArray(root.props.children).find((child) => isValidElement(child) && child.type === 'textarea') as ReactElement<{
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    }>;
    const submit = vi.fn();
    const preventDefault = vi.fn();
    const event = {
      key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false,
      nativeEvent: { isComposing: false }, currentTarget: { form: { requestSubmit: submit } }, preventDefault,
    };
    const press = (overrides: Partial<typeof event>) => input.props.onKeyDown({ ...event, ...overrides } as KeyboardEvent<HTMLTextAreaElement>);
    press({});
    expect(submit).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    press({ shiftKey: true });
    press({ nativeEvent: { isComposing: true } });
    press({ metaKey: true });
    press({ repeat: true });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
