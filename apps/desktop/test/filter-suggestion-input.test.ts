import { Children, isValidElement, type ComponentProps, type ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ index: 0, values: [] as unknown[] }));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useId: () => 'filter',
    useRef: () => ({ current: null }),
    useEffect: () => {},
    useState: (initial: unknown) => {
      const index = hooks.index++;
      if (!(index in hooks.values)) hooks.values[index] = initial;
      return [hooks.values[index], (value: unknown) => { hooks.values[index] = value; }];
    },
  };
});
vi.mock('../src/renderer/src/api', () => ({ api: {}, errorInfo: vi.fn() }));
vi.mock('../src/renderer/src/column-suggestions', () => ({
  saveColumnSuggestions: vi.fn(),
  useColumnSuggestions: (select: (state: { records: { column: string; values: string[] }[] }) => unknown) =>
    select({ records: [{ column: 'company_code', values: ['DUYTAN', 'BATICO', 'BAX', 'CONIMEX'] }] }),
}));

import { SuggestionFilterInput } from '../src/renderer/src/components/ColumnSuggestions';

type Input = ReactElement<ComponentProps<'input'>>;

function fixture(multiple = false) {
  let value = '';
  const onChange = vi.fn((next: string) => { value = next; });
  const onKeyDown = vi.fn();
  const render = () => {
    hooks.index = 0;
    return SuggestionFilterInput({ column: 'company_code', multiple, value, onChange, onKeyDown });
  };
  const input = () => Children.toArray(render().props.children).find((node) => isValidElement(node) && node.type === 'input') as Input;
  const type = (next: string) => input().props.onChange?.({ target: { value: next } } as never);
  function press(key: string, overrides: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; nativeEvent: { isComposing: boolean } }> = {}) {
    const event = {
      key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, nativeEvent: { isComposing: false },
      preventDefault: vi.fn(), stopPropagation: vi.fn(), ...overrides,
    };
    input().props.onKeyDown?.(event as never);
    return event;
  }
  return { input, type, press, onChange, onKeyDown, value: () => value };
}

beforeEach(() => { hooks.index = 0; hooks.values = []; });

it('accepts the first matching filter suggestion with Tab and lets the next Tab move focus', () => {
  const f = fixture();
  f.type('b');
  expect(f.input().props['aria-expanded']).toBe(true);
  expect(f.press('Tab').preventDefault).toHaveBeenCalledOnce();
  expect(f.value()).toBe('BATICO');
  expect(f.input().props['aria-expanded']).toBe(false);
  expect(f.press('Tab').preventDefault).not.toHaveBeenCalled();
  expect(f.press('Enter').preventDefault).not.toHaveBeenCalled();
  expect(f.onKeyDown).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'Enter' }));
});

it('completes only the last item of an IN filter', () => {
  const f = fixture(true);
  f.type('DUYTAN, b');
  expect(f.press('Tab').preventDefault).toHaveBeenCalledOnce();
  expect(f.value()).toBe('DUYTAN, BATICO');
});

it('keeps native navigation when nothing matches or Tab is modified or composing', () => {
  const f = fixture();
  f.type('unknown');
  expect(f.press('Tab').preventDefault).not.toHaveBeenCalled();
  f.type('b');
  for (const modifiers of [{ shiftKey: true }, { ctrlKey: true }, { nativeEvent: { isComposing: true } }]) {
    expect(f.press('Tab', modifiers).preventDefault).not.toHaveBeenCalled();
    expect(f.value()).toBe('b');
  }
  f.press('Escape');
  expect(f.input().props['aria-expanded']).toBe(false);
  expect(f.press('Tab').preventDefault).not.toHaveBeenCalled();
});

it('supports navigating suggestions with arrows and accepting the highlighted value', () => {
  const f = fixture();
  f.type('b');
  f.press('ArrowDown');
  f.press('ArrowDown');
  expect(f.press('Tab').preventDefault).toHaveBeenCalledOnce();
  expect(f.value()).toBe('BAX');
});
