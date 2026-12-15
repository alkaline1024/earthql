import { useEffect, useId, useRef, type ReactNode } from 'react';
import { APP_LANGUAGES, useAppLanguage } from '../app-language';
import { localizeUiText } from '../../../shared/ui-labels';
import { ContextMenuIcon } from './ContextMenuItem';
import { MaterialIcon } from './MaterialIcon';
import { useAnchoredMenu } from './ToolbarMenu';

const appLanguageLabels = { en: 'EN (English)', th: 'TH (ไทย)' };

export function AppLanguageMenu() {
  const { language, select } = useAppLanguage();
  return <LanguageMenu label={localizeUiText(language, 'App language')} language={language}
    options={APP_LANGUAGES} labels={appLanguageLabels} onSelect={select}
    triggerLabel={language.toUpperCase()}
    leadingIcon={
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <path d="M3 12h18" />
      </svg>
    } />;
}

export function LanguageMenu<Language extends 'auto' | 'th' | 'en'>({
  label, language, options, labels, onSelect, leadingIcon, triggerLabel,
}: {
  label: string;
  language: Language;
  options: readonly Language[];
  labels: Record<Language, string>;
  onSelect: (language: Language) => void;
  leadingIcon?: ReactNode;
  triggerLabel?: string;
}) {
  const { open, setOpen, root } = useAnchoredMenu();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  function close() {
    trigger.current?.focus();
    setOpen(false);
  }

  return (
    <div className="workspace-control no-drag" ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}>
      <button className="btn small ghost workspace-launcher" type="button" ref={trigger}
        aria-label={`${label} · ${labels[language]}`} title={label}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          setOpen(true);
        }}>
        {leadingIcon}
        <span>{triggerLabel ?? labels[language]}</span>
        {!leadingIcon && <MaterialIcon name="chevron" size={12} />}
      </button>
      {open && <div className="toolbar-menu workspace-menu language-menu" id={id}
        role="menu" aria-label={label} ref={menu}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
          const index = items.findIndex((item) => item === document.activeElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}>
        <div className="workspace-menu-heading muted small" aria-hidden="true">{label}</div>
        {options.map((option) => (
          <button key={option} type="button" role="menuitemradio" tabIndex={-1} aria-checked={language === option}
            onClick={() => { onSelect(option); close(); }}>
            <span lang={option === 'auto' ? undefined : option}>{labels[option]}</span>
            {language === option && <ContextMenuIcon name="default" />}
          </button>
        ))}
      </div>}
    </div>
  );
}
