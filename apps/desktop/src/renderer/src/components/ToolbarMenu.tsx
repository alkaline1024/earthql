import { useAppLanguage } from '../app-language';
import { localizeUiText } from '../../../shared/ui-labels';
import { UiLabel } from './LocalizedText';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useRef, useState, type ReactNode } from 'react';

function ChevronDown() {
  return (
    <MaterialIcon name="chevron" size={12} className="toolbar-chevron" />
  );
}

/** Open state + click-outside/Escape dismissal for a menu anchored under a toolbar button. */
export function useAnchoredMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, root };
}

/** A toolbar button whose whole body opens a dropdown menu (e.g. the row-limit picker). */
export function ToolbarDropdown({
  trigger,
  title,
  disabled,
  align = 'left',
  children,
}: {
  trigger: ReactNode;
  title?: string;
  disabled?: boolean;
  align?: 'left' | 'right';
  /** Receives `close` — call it from each leaf item's onClick after running the action. */
  children: (close: () => void) => ReactNode;
}) {
  const language = useAppLanguage((state) => state.language);
  const { open, setOpen, root } = useAnchoredMenu();
  const close = () => setOpen(false);
  return (
    <div className="toolbar-dropdown no-drag" ref={root}>
      <button type="button" className="btn small" title={title ? localizeUiText(language, title) : undefined} disabled={disabled} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        {trigger}
        <ChevronDown />
      </button>
      {open && (
        <div className={`toolbar-menu${align === 'right' ? ' align-right' : ''}`} role="menu">
          {children(close)}
        </div>
      )}
    </div>
  );
}

/** A primary action button with a separate chevron that opens a menu of related actions (e.g. Run). */
export function SplitButton({
  label,
  title,
  onClick,
  disabled,
  className,
  menuLabel,
  menuClassName,
  align = 'left',
  children,
}: {
  label: ReactNode;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  menuLabel: string;
  menuClassName?: string;
  align?: 'left' | 'right';
  /** Receives `close` — call it from each leaf item's onClick after running the action. */
  children: (close: () => void) => ReactNode;
}) {
  const language = useAppLanguage((state) => state.language);
  const { open, setOpen, root } = useAnchoredMenu();
  const close = () => setOpen(false);
  return (
    <div className="split-btn no-drag" ref={root}>
      <button type="button" className={`btn small${className ? ` ${className}` : ''}`} title={title ? localizeUiText(language, title) : undefined} disabled={disabled} onClick={onClick}>
        <UiLabel>{label}</UiLabel>
      </button>
      <button
        type="button"
        className={`btn small split-btn-chevron${className ? ` ${className}` : ''}`}
        aria-label={localizeUiText(language, menuLabel)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown />
      </button>
      {open && (
        <div className={`toolbar-menu${align === 'right' ? ' align-right' : ''}${menuClassName ? ` ${menuClassName}` : ''}`} role="menu" aria-label={localizeUiText(language, menuLabel)}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
