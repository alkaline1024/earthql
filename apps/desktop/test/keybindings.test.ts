import { describe, expect, it } from 'vitest';
import {
  SHORTCUTS,
  acceleratorFromEvent,
  effectiveAccelerator,
  findConflict,
  isRebindable,
  matchesAccelerator,
  normalizeAccelerator,
  sanitizeOverrides,
  shortcutDisplay,
  shortcutMatchesSearch,
  shortcutDef,
  splitKeys,
  toAria,
  toSymbols,
  validateAccelerator,
} from '../src/shared/keybindings';

const key = (code: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}, k = code) => ({
  key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods,
});

describe('shortcut registry', () => {
  it('has unique ids', () => {
    const ids = SHORTCUTS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every menu shortcut a unique menu command', () => {
    const menu = SHORTCUTS.filter((d) => d.kind === 'menu');
    expect(menu.every((d) => !!d.command)).toBe(true);
    expect(new Set(menu.map((d) => d.command)).size).toBe(menu.length);
  });

  it('has valid, canonical default accelerators', () => {
    for (const def of SHORTCUTS.filter((d) => d.accelerator)) {
      expect(validateAccelerator(def.accelerator!), def.id).toBeNull();
      expect(normalizeAccelerator(def.accelerator!), def.id).toBe(def.accelerator);
    }
  });

  it('never defaults two shortcuts in overlapping focus contexts to the same keys', () => {
    for (const def of SHORTCUTS.filter((d) => d.accelerator)) {
      expect(findConflict(def.id, def.accelerator!, {}), def.id).toBeUndefined();
    }
  });

  it('shares command D between text editors and grid row duplication', () => {
    const next = shortcutDef('editor-select-next-occurrence')!;
    const duplicate = shortcutDef('grid-duplicate-rows')!;
    expect(next.accelerator).toBe(duplicate.accelerator);
    expect(findConflict(duplicate.id, duplicate.accelerator!, {})).toBeUndefined();
    expect(findConflict('new-sql-tab', next.accelerator!, {})?.id).toBe(next.id);
  });

  it('only rebinds shortcuts that are not built in', () => {
    expect(isRebindable(shortcutDef('close-tab')!)).toBe(true);
    expect(isRebindable(shortcutDef('table-delete')!)).toBe(true);
    expect(isRebindable(shortcutDef('sys-copy')!)).toBe(false);
  });
});

describe('requested shortcuts', () => {
  it('opens Ask AI with a rebindable shortcut without conflicting with Beautify', () => {
    const ai = shortcutDef('open-ask-ai')!;
    expect(isRebindable(ai)).toBe(true);
    expect(ai.command).toBe('open-ask-ai');
    expect(matchesAccelerator(key('KeyI', { metaKey: true }), effectiveAccelerator(ai.id, {}))).toBe(true);
    expect(matchesAccelerator(key('KeyB', { metaKey: true, altKey: true }), effectiveAccelerator('beautify', {}))).toBe(true);
    expect(matchesAccelerator(key('KeyI', { metaKey: true }), effectiveAccelerator(ai.id, { [ai.id]: null }))).toBe(false);
    expect(matchesAccelerator(key('KeyK', { metaKey: true, altKey: true }), effectiveAccelerator(ai.id, { [ai.id]: 'CmdOrCtrl+Alt+K' }))).toBe(true);
    expect(findConflict('beautify', 'CmdOrCtrl+I', {})?.id).toBe(ai.id);
  });

  it('matches add row on the shifted plus key and displays its symbol', () => {
    const accelerator = effectiveAccelerator('grid-add-row', {});
    expect(matchesAccelerator(key('Equal', { metaKey: true, shiftKey: true }, '+'), accelerator)).toBe(true);
    expect(matchesAccelerator(key('Equal', { metaKey: true }, '='), accelerator)).toBe(false);
    expect(toSymbols(accelerator!)).toBe('⌘⇧+');
  });

  it('binds close other tabs to command shift O', () => {
    expect(matchesAccelerator(key('KeyO', { metaKey: true, shiftKey: true }, 'O'), effectiveAccelerator('close-other-tabs', {}))).toBe(true);
    expect(shortcutDef('close-other-tabs')?.command).toBe('close-other-tabs');
  });
});

describe('accelerator formatting', () => {
  it('renders Mac symbols with no separators', () => {
    expect(toSymbols('CmdOrCtrl+Shift+T')).toBe('⌘⇧T');
    expect(toSymbols('CmdOrCtrl+Enter')).toBe('⌘↵');
    expect(toSymbols('Alt+Backspace')).toBe('⌥⌫');
    expect(toSymbols('CmdOrCtrl+[')).toBe('⌘[');
    expect(toSymbols('Ctrl+Alt+Shift+CmdOrCtrl+Up')).toBe('⌘⌃⌥⇧↑');
  });

  it('normalizes aliases and modifier order', () => {
    expect(normalizeAccelerator('cmd+shift+t')).toBe('CmdOrCtrl+Shift+T');
    expect(normalizeAccelerator('Shift+Option+Control+Command+k')).toBe('CmdOrCtrl+Ctrl+Alt+Shift+K');
    expect(normalizeAccelerator('Cmd+Return')).toBe('CmdOrCtrl+Enter');
    expect(normalizeAccelerator('Cmd+Bogus')).toBeNull();
    expect(normalizeAccelerator('Hyper+T')).toBeNull();
  });

  it('gives the ARIA word form', () => {
    expect(toAria('CmdOrCtrl+Shift+T')).toBe('Meta+Shift+T');
    expect(toAria('Ctrl+Space')).toBe('Control+Space');
  });
});

describe('keycap splitting', () => {
  it('puts every modifier and the key on its own cap', () => {
    expect(splitKeys('⌘⇧T')).toEqual([['⌘', '⇧', 'T']]);
    expect(splitKeys('⌥⌫')).toEqual([['⌥', '⌫']]);
    expect(splitKeys('⌘[')).toEqual([['⌘', '[']]);
  });

  it('keeps multi-character keys whole and separates alternatives', () => {
    expect(splitKeys('⇧F10')).toEqual([['⇧', 'F10']]);
    expect(splitKeys('↵ F2')).toEqual([['↵'], ['F2']]);
    expect(splitKeys('Home End')).toEqual([['Home'], ['End']]);
    expect(splitKeys('⇧↑ ⇧↓')).toEqual([['⇧', '↑'], ['⇧', '↓']]);
  });

  it('survives an empty or modifier-only string', () => {
    expect(splitKeys('')).toEqual([]);
    expect(splitKeys('⌘')).toEqual([['⌘']]);
  });
});

describe('recording keystrokes', () => {
  it('builds accelerators from the physical key, ignoring what Shift types', () => {
    expect(acceleratorFromEvent(key('KeyT', { metaKey: true, shiftKey: true }, 'T'))).toBe('CmdOrCtrl+Shift+T');
    expect(acceleratorFromEvent(key('BracketLeft', { metaKey: true, shiftKey: true }, '{'))).toBe('CmdOrCtrl+Shift+[');
    expect(acceleratorFromEvent(key('Digit1', { metaKey: true }, '1'))).toBe('CmdOrCtrl+1');
    expect(acceleratorFromEvent(key('ArrowUp', { altKey: true }))).toBe('Alt+Up');
    expect(acceleratorFromEvent(key('Backspace', { metaKey: true }))).toBe('CmdOrCtrl+Backspace');
    expect(acceleratorFromEvent(key('F5'))).toBe('F5');
  });

  it('returns null while only modifiers are held', () => {
    expect(acceleratorFromEvent(key('MetaLeft', { metaKey: true }, 'Meta'))).toBeNull();
    expect(acceleratorFromEvent(key('ShiftLeft', { shiftKey: true }, 'Shift'))).toBeNull();
  });

  it('matches events against accelerators exactly', () => {
    expect(matchesAccelerator(key('Backspace', { metaKey: true }), 'CmdOrCtrl+Backspace')).toBe(true);
    expect(matchesAccelerator(key('Backspace', { metaKey: true, shiftKey: true }), 'CmdOrCtrl+Backspace')).toBe(false);
    expect(matchesAccelerator(key('Backspace', { altKey: true }), 'Alt+Backspace')).toBe(true);
    expect(matchesAccelerator(key('Backspace', { altKey: true }), null)).toBe(false);
  });
  it('reserves unmodified deletion for the grid without consuming modified table actions', () => {
    const accelerator = effectiveAccelerator('grid-delete-rows', {});
    expect(validateAccelerator(accelerator!)).toBeNull();
    expect(matchesAccelerator(key('Backspace'), accelerator)).toBe(true);
    expect(matchesAccelerator(key('Backspace', { metaKey: true }), accelerator)).toBe(false);
    expect(matchesAccelerator(key('Backspace', { altKey: true }), accelerator)).toBe(false);
    expect(findConflict('close-tab', 'Backspace', {})?.id).toBe('grid-delete-rows');
    expect(matchesAccelerator(key('Backspace'), effectiveAccelerator('grid-delete-rows', { 'grid-delete-rows': null }))).toBe(false);
  });
});

describe('validation and conflicts', () => {
  it('requires a command modifier for typing keys', () => {
    expect(validateAccelerator('CmdOrCtrl+T')).toBeNull();
    expect(validateAccelerator('Alt+Up')).toBeNull();
    expect(validateAccelerator('F6')).toBeNull();
    expect(validateAccelerator('T')).not.toBeNull();
    expect(validateAccelerator('Shift+T')).not.toBeNull();
    expect(validateAccelerator('nonsense+')).not.toBeNull();
  });

  it('finds rebindable and built-in conflicts, ignoring the shortcut itself', () => {
    expect(findConflict('new-sql-tab', 'CmdOrCtrl+W', {})?.id).toBe('close-tab');
    expect(findConflict('close-tab', 'CmdOrCtrl+W', {})).toBeUndefined();
    expect(findConflict('new-sql-tab', 'CmdOrCtrl+C', {})?.id).toBe('sys-copy');
    expect(findConflict('new-sql-tab', 'CmdOrCtrl+Alt+Shift+9', {})).toBeUndefined();
  });

  it('honours overrides when checking conflicts', () => {
    expect(findConflict('new-sql-tab', 'CmdOrCtrl+W', { 'close-tab': null })).toBeUndefined();
    expect(findConflict('new-sql-tab', 'CmdOrCtrl+Alt+W', { 'close-tab': 'CmdOrCtrl+Alt+W' })?.id).toBe('close-tab');
  });
});

describe('overrides', () => {
  it('falls back to the default, and treats null as unbound', () => {
    expect(effectiveAccelerator('close-tab', {})).toBe('CmdOrCtrl+W');
    expect(effectiveAccelerator('close-tab', { 'close-tab': 'CmdOrCtrl+Alt+W' })).toBe('CmdOrCtrl+Alt+W');
    expect(effectiveAccelerator('close-tab', { 'close-tab': null })).toBeNull();
    expect(effectiveAccelerator('missing', {})).toBeNull();
  });

  it('cannot override built-in shortcuts', () => {
    expect(effectiveAccelerator('sys-copy', { 'sys-copy': 'CmdOrCtrl+K' })).toBe('CmdOrCtrl+C');
  });

  it('shows built-in shortcuts and the overridden ones', () => {
    expect(shortcutDisplay(shortcutDef('close-tab')!, {})).toBe('⌘W');
    expect(shortcutDisplay(shortcutDef('close-tab')!, { 'close-tab': null })).toBe('');
    expect(shortcutDisplay(shortcutDef('grid-move')!, {})).toBe('↑ ↓ ← →');
    expect(shortcutDisplay(shortcutDef('sys-copy')!, {})).toBe('⌘C');
  });

  it('sanitizes stored data', () => {
    expect(
      sanitizeOverrides({
        'close-tab': 'cmd+alt+w',
        'new-sql-tab': null,
        refresh: 'CmdOrCtrl+R',
        'sys-copy': 'CmdOrCtrl+K',
        bogus: 'CmdOrCtrl+B',
        run: 'T',
        cancel: 42,
      }),
    ).toEqual({ 'close-tab': 'CmdOrCtrl+Alt+W', 'new-sql-tab': null });
    expect(sanitizeOverrides({ 'new-sql-tab': 'CmdOrCtrl+D', 'grid-duplicate-rows': 'CmdOrCtrl+Shift+L' })).toEqual({});
    expect(sanitizeOverrides('nope')).toEqual({});
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides([])).toEqual({});
  });
});

describe('Data grid restore shortcuts and search', () => {
  it('keeps restore distinct from cell undo and redo', () => {
    const restore = { ctrlKey: true, metaKey: true };
    expect(matchesAccelerator(key('KeyZ', restore), effectiveAccelerator('grid-restore-saved', {}))).toBe(true);
    expect(matchesAccelerator(key('KeyZ', { ...restore, shiftKey: true }), effectiveAccelerator('grid-undo-restore', {}))).toBe(true);
    expect(matchesAccelerator(key('KeyZ', restore), effectiveAccelerator('editor-undo', {}))).toBe(false);
    expect(shortcutDef('editor-undo')?.category).toBe('Data grid');
    expect(shortcutDef('editor-redo')?.category).toBe('Data grid');
  });

  it('searches by readable chords, key symbols and the effective binding', () => {
    const restore = shortcutDef('grid-restore-saved')!;
    expect(shortcutMatchesSearch(restore, {}, 'Control + Command + Z')).toBe(true);
    expect(shortcutMatchesSearch(restore, {}, '⌃⌘Z')).toBe(true);
    expect(shortcutMatchesSearch(restore, {}, '⇧⌃⌘Z')).toBe(false);
    expect(shortcutMatchesSearch(restore, { [restore.id]: 'CmdOrCtrl+K' }, '⌘K')).toBe(true);
    expect(shortcutMatchesSearch(restore, { [restore.id]: 'CmdOrCtrl+K' }, '⌃⌘Z')).toBe(false);
    expect(shortcutMatchesSearch(shortcutDef('grid-open')!, {}, 'Enter')).toBe(true);
  });
});
