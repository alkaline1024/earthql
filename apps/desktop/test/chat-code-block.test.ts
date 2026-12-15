import { Children, isValidElement, type ReactElement } from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  copied: false,
  timer: { current: undefined as ReturnType<typeof setTimeout> | undefined },
  toast: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: () => [state.copied, (value: boolean) => { state.copied = value; }],
    useRef: () => state.timer,
    useEffect: () => {},
  };
});
vi.mock('../src/renderer/src/api', () => ({ errorInfo: (error: Error) => ({ message: error.message }) }));
vi.mock('../src/renderer/src/store', () => ({ useApp: { getState: () => ({ toast: state.toast }) } }));

import { ChatCodeBlock } from '../src/renderer/src/components/ChatCodeBlock';

type ElementProps = { children?: React.ReactNode; onClick?: () => void };
function buttons(element: ReactElement): ReactElement<ElementProps>[] {
  const result: ReactElement<ElementProps>[] = [];
  function visit(child: React.ReactNode) {
    if (!isValidElement<ElementProps>(child)) return;
    if (child.type === 'button') result.push(child);
    Children.forEach(child.props.children, visit);
  }
  visit(element);
  return result;
}

describe('chat code actions', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.copied = false;
    state.timer.current = undefined;
    state.toast.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('opens the supplied SQL and shows a checkmark until copy feedback expires', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const open = vi.fn();
    const render = () => buttons(ChatCodeBlock({ code: 'select 1;', language: 'SQL', onOpenSql: open }));
    render()[1].props.onClick?.();
    expect(open).toHaveBeenCalledWith('select 1;');
    render()[0].props.onClick?.();
    await vi.waitFor(() => expect(state.copied).toBe(true));
    expect(writeText).toHaveBeenCalledWith('select 1;');
    const copied = render()[0];
    expect(Children.toArray(copied.props.children).at(-1)).toMatchObject({ props: { children: 'Copied' } });
    expect(Children.toArray(copied.props.children).some((child) => isValidElement(child) && child.type === 'svg')).toBe(true);
    vi.advanceTimersByTime(1600);
    expect(Children.toArray(render()[0].props.children).at(-1)).toMatchObject({ props: { children: 'Copy' } });
  });

  it('reports clipboard failures instead of showing success', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard denied')) } });
    buttons(ChatCodeBlock({ code: 'select 1;' }))[0].props.onClick?.();
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledWith('error', 'Clipboard denied'));
    expect(state.copied).toBe(false);
  });
});
