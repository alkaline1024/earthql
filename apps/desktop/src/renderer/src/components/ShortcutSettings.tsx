import { RichAppMessage, UiLabel } from './LocalizedText';
import { useAppMessage } from '../app-language';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useMemo, useState } from 'react';
import {
  SHORTCUTS,
  SHORTCUT_CATEGORIES,
  acceleratorFromEvent,
  findConflict,
  isRebindable,
  shortcutDisplay,
  shortcutMatchesSearch,
  sanitizeOverrides,
  toSymbols,
  validateAccelerator,
  type ShortcutDef,
  type KeybindingOverrides,
} from '../../../shared/keybindings';
import { api } from '../api';
import { useApp } from '../store';
import { Keys } from './Shortcut';

function PencilIcon() {
  return (
    <MaterialIcon name="edit" size={14} />
  );
}

const SEARCH_CAPTURE = 'shortcut-search';

interface Problem {
  id: string;
  message: string;
  /** Set when the clash is with another rebindable shortcut the user may take over. */
  takeOver?: { from: ShortcutDef; accelerator: string };
}

export function ShortcutSettings({ overrides, onChange }: {
  overrides: KeybindingOverrides;
  onChange: (overrides: KeybindingOverrides) => void;
}) {
  const [filter, setFilter] = useState('');
  const text = useAppMessage();
  const [recording, setRecording] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => setProblem(null), [overrides]);

  // Native menu accelerators would fire (and swallow) the keystroke being recorded, so the menu
  // is stripped of them for as long as a row is waiting for keys.
  useEffect(() => {
    if (!recording) return;
    void api.keybindings.apply(useApp.getState().keybindings, true).catch(() => undefined);
    return () => {
      void api.keybindings.apply(useApp.getState().keybindings, false).catch(() => undefined);
    };
  }, [recording]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (event.key === 'Escape' && bare) {
        setRecording(null);
        setProblem(null);
        return;
      }
      if (recording === SEARCH_CAPTURE) {
        const accelerator = acceleratorFromEvent(event);
        if (accelerator) {
          setFilter(toSymbols(accelerator));
          setRecording(null);
        }
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && bare) {
        onChange({ ...overrides, [recording]: null });
        setRecording(null);
        setProblem(null);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) return;
      const invalid = validateAccelerator(accelerator);
      if (invalid) {
        setProblem({ id: recording, message: invalid });
        return;
      }
      const conflict = findConflict(recording, accelerator, overrides);
      if (conflict) {
        if (isRebindable(conflict)) {
          setProblem({ id: recording, message: `${toSymbols(accelerator)} is already used by “${conflict.label}”.`, takeOver: { from: conflict, accelerator } });
          setRecording(null);
        } else {
          setProblem({ id: recording, message: `${toSymbols(accelerator)} is built in for “${conflict.label}”. Try another.` });
        }
        return;
      }
      onChange(sanitizeOverrides({ ...overrides, [recording]: accelerator }));
      setRecording(null);
      setProblem(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, onChange, overrides]);

  const needle = filter.trim().toLowerCase();
  const groups = useMemo(
    () =>
      SHORTCUT_CATEGORIES.map((category) => ({
        category,
        defs: SHORTCUTS.filter(
          (def) =>
            def.category === category &&
            shortcutMatchesSearch(def, overrides, needle),
        ),
      })).filter((group) => group.defs.length),
    [needle, overrides],
  );

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row" style={{ gap: 8 }}>
        <input
          className="input grow"
          type="search"
          placeholder={text('shortcutSettings.searchByNameOrShortcut')}
          aria-label="Search by name or shortcut"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button type="button" className="btn small" aria-pressed={recording === SEARCH_CAPTURE}
          onClick={() => { setProblem(null); setRecording(recording === SEARCH_CAPTURE ? null : SEARCH_CAPTURE); }}
          onBlur={() => { if (recording === SEARCH_CAPTURE) setRecording(null); }}>
          <UiLabel>{recording === SEARCH_CAPTURE ? 'Press shortcut…' : 'Search by keys'}</UiLabel>
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        <RichAppMessage id="shortcutSettings.recordingHelp" values={{ cancelKey: <Keys keys="⎋" />, removeKey: <Keys keys="⌫" /> }} />
      </p>
      {groups.length === 0 && <p className="muted">No shortcuts match “{filter}”.</p>}
      {groups.map(({ category, defs }) => (
        <section key={category}>
          <h3 className="settings-h"><UiLabel>{category}</UiLabel></h3>
          <div className="shortcut-list">
            {defs.map((def) => {
              const rebindable = isRebindable(def);
              const isRecording = recording === def.id;
              const display = shortcutDisplay(def, overrides);
              const changed = rebindable && Object.prototype.hasOwnProperty.call(overrides, def.id);
              const rowProblem = problem?.id === def.id ? problem : null;
              return (
                <div key={def.id} className="shortcut-row">
                  <div className="shortcut-label">
                    <span><UiLabel>{def.label}</UiLabel></span>
                    {def.note && <span className="muted small"><UiLabel>{def.note}</UiLabel></span>}
                    {rowProblem && (
                      <span className="shortcut-problem small" role="alert">
                        {rowProblem.message}
                        {rowProblem.takeOver && (
                          <>
                            {' '}
                            <button
                              type="button"
                              className="btn small"
                              onClick={() => {
                                onChange(sanitizeOverrides({ ...overrides, [rowProblem.takeOver!.from.id]: null, [def.id]: rowProblem.takeOver!.accelerator }));
                                setProblem(null);
                              }}
                            >
                              Reassign
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                  <div className="shortcut-keys">
                    {changed && (
                      <button
                        type="button"
                        className="btn small ghost"
                        title={`Restore default (${def.accelerator ? toSymbols(def.accelerator) : 'none'})`}
                        onClick={() => {
                          const conflict = def.accelerator && findConflict(def.id, def.accelerator, overrides);
                          if (conflict && def.accelerator) {
                            setProblem({
                              id: def.id,
                              message: `${toSymbols(def.accelerator)} is already used by “${conflict.label}”.`,
                              takeOver: isRebindable(conflict) ? { from: conflict, accelerator: def.accelerator } : undefined,
                            });
                            return;
                          }
                          const next = { ...overrides };
                          delete next[def.id];
                          onChange(next);
                        }}
                      >
                        Reset
                      </button>
                    )}
                    {isRecording ? (
                      <span className="shortcut-prompt"><UiLabel>Press shortcut…</UiLabel></span>
                    ) : display ? (
                      <span className={rebindable ? undefined : 'shortcut-fixed'} title={rebindable ? undefined : 'Built in — cannot be changed'}>
                        <Keys keys={display} />
                      </span>
                    ) : (
                      <span className="muted small"><UiLabel>Not set</UiLabel></span>
                    )}
                    {rebindable ? (
                      <button
                        type="button"
                        className={`shortcut-edit${isRecording ? ' recording' : ''}`}
                        title={isRecording ? 'Press the new keys (⎋ cancels)' : `Change shortcut for ${def.label}`}
                        aria-label={`${def.label} shortcut: ${display || 'not set'}. Click to change.`}
                        onClick={() => { setProblem(null); setRecording(isRecording ? null : def.id); }}
                        onBlur={() => isRecording && setRecording(null)}
                      >
                        <PencilIcon />
                      </button>
                    ) : (
                      <span className="shortcut-edit-spacer" aria-hidden="true" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
