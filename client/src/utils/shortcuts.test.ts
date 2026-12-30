import { describe, it, expect } from 'vitest';
import { validateShortcut, matchesShortcut, parseShortcut, formatShortcut, normalizeShortcut, shortcutFromEvent, setShortcutRecording, DEFAULT_SHORTCUTS, NOT_SET } from './shortcuts';

const ev = (init: Partial<KeyboardEvent>) => init as KeyboardEvent;

describe('shortcuts', () => {
  it('rejects browser-reserved combos (P3.7)', () => {
    expect(validateShortcut('ctrl+t', 'search', {})).toMatch(/used by the browser/);
    expect(validateShortcut('Ctrl+W', 'save', {})).toMatch(/used by the browser/);
  });
  it('rejects a collision with another action (P3.5)', () => {
    expect(validateShortcut('ctrl+enter', 'save', {})).toMatch(/already used/);
    expect(validateShortcut('ctrl+j', 'save', {})).toBeNull();
  });
  it('rejects malformed shortcuts', () => {
    expect(parseShortcut('ctrl+')).toBeNull();
    expect(validateShortcut('ctrl+ctrl', 'send', {})).not.toBeNull();
  });
  it('matches modifiers exactly', () => {
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'K' }), 'ctrl+k')).toBe(true);
    expect(matchesShortcut(ev({ metaKey: true, key: 'k' }), 'ctrl+k')).toBe(true);
    expect(matchesShortcut(ev({ ctrlKey: true, shiftKey: true, key: 'k' }), 'ctrl+k')).toBe(false);
    expect(matchesShortcut(ev({ ctrlKey: true, shiftKey: true, key: 'p' }), 'ctrl+shift+p')).toBe(true);
  });
  it('matches Alt+letter by key code (macOS Option composes another character)', () => {
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: '‰', code: 'KeyR' }), 'alt+shift+r')).toBe(true);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'Í', code: 'KeyS' }), 'alt+shift+s')).toBe(true);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: '‰', code: 'KeyR' }), 'alt+shift+s')).toBe(false);
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'x', code: 'KeyR' }), 'ctrl+r')).toBe(false); // no Alt: the key decides
  });
  it('ENV-CTRL-S: matches Ctrl+letter by key code on a non-Latin layout (Hebrew S key gives ד)', () => {
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'ד', code: 'KeyS' }), 'ctrl+s')).toBe(true);
    expect(matchesShortcut(ev({ metaKey: true, key: 'ד', code: 'KeyS' }), 'ctrl+s')).toBe(true);
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'ק', code: 'KeyE' }), 'ctrl+s')).toBe(false);
  });
  it('the response shortcuts are free by default', () => {
    expect(validateShortcut('alt+shift+r', 'validateResponse', {})).toBeNull();
    expect(validateShortcut('alt+shift+s', 'saveSnapshot', {})).toBeNull();
    expect(validateShortcut('alt+shift+r', 'saveSnapshot', {})).toMatch(/already used/);
  });
  it('TEST-FROM-RESPONSE: Alt+Shift+E is free, rebindable and matches the macOS dead key', () => {
    expect(DEFAULT_SHORTCUTS.addTest).toBe('alt+shift+e');
    expect(validateShortcut('alt+shift+e', 'addTest', {})).toBeNull();
    expect(Object.values(DEFAULT_SHORTCUTS).filter((v) => v === 'alt+shift+e')).toHaveLength(1);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: '´', code: 'KeyE' }), 'alt+shift+e')).toBe(true);
  });
  it('OBJ-TO-JSON: Alt+Shift+J is the free, rebindable default and matches the composed macOS key', () => {
    expect(DEFAULT_SHORTCUTS.objectToJson).toBe('alt+shift+j');
    expect(validateShortcut('alt+shift+j', 'objectToJson', {})).toBeNull();
    expect(validateShortcut('alt+shift+j', 'saveSnapshot', {})).toMatch(/already used/);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'Ô', code: 'KeyJ' }), 'alt+shift+j')).toBe(true);
  });
  // TABS-LIMIT: move the tab with Alt+Shift+PageUp/PageDown; Ctrl+Shift+PgUp/PgDn belong to the browser.
  it('TABS-LIMIT: moveTabLeft/moveTabRight defaults, reserved Ctrl+Shift+PgUp/PgDn, PgUp/PgDn labels', () => {
    expect(DEFAULT_SHORTCUTS.moveTabLeft).toBe('alt+shift+pageup');
    expect(DEFAULT_SHORTCUTS.moveTabRight).toBe('alt+shift+pagedown');
    expect(validateShortcut('alt+shift+pageup', 'moveTabLeft', {})).toBeNull();
    expect(validateShortcut('ctrl+shift+pageup', 'moveTabLeft', {})).toMatch(/used by the browser/);
    expect(validateShortcut('ctrl+shift+pagedown', 'moveTabRight', {})).toMatch(/used by the browser/);
    expect(formatShortcut('alt+shift+pageup', true)).toBe('⌥⇧PgUp');
    expect(formatShortcut('alt+shift+pagedown', false)).toBe('Alt+Shift+PgDn');
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'PageDown', code: 'PageDown' }), 'alt+shift+pagedown')).toBe(true);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'PageUp', code: 'PageUp' }), 'alt+shift+pagedown')).toBe(false);
  });
  // UX-N1: a shortcut is recorded from a key press.
  it('records a press, keeping non-English layouts working', () => {
    const press = (init: Partial<KeyboardEvent>) => shortcutFromEvent(ev({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init }));
    expect(press({ key: 'Control', ctrlKey: true })).toBeNull();
    expect(press({ ctrlKey: true, key: 'ד', code: 'KeyS' })).toBe('ctrl+s');
    expect(press({ altKey: true, shiftKey: true, key: '‰', code: 'KeyR' })).toBe('alt+shift+r');
    expect(press({ ctrlKey: true, key: 'a', code: 'KeyQ' })).toBe('ctrl+a'); // AZERTY keeps its letter
    expect(press({ ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' })).toBe('ctrl+shift+1');
    expect(matchesShortcut(ev({ ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' }), 'ctrl+shift+1')).toBe(true);
    expect(press({ metaKey: true, key: ' ', code: 'Space' })).toBe('ctrl+space');
    expect(matchesShortcut(ev({ ctrlKey: true, key: ' ', code: 'Space' }), 'ctrl+space')).toBe(true);
  });
  it('refuses with a plain reason, and keeps old stored spellings', () => {
    expect(validateShortcut('shift+a', 'save', {}, false)).toMatch(/^Hold Ctrl or Alt/);
    expect(validateShortcut('ctrl+c', 'save', {}, false)).toBe('Ctrl+C is used for editing text. Choose another one.');
    expect(validateShortcut('ctrl+k', 'save', {}, false)).toBe('Ctrl+K is already used by “Global search”.');
    expect(validateShortcut('ctrl+j', 'save', { search: 'cmd+j' }, false)).toMatch(/already used/);
    expect(normalizeShortcut('Shift+Cmd+S')).toBe('ctrl+shift+s');
  });
  it('a removed shortcut never fires, and none fires while recording', () => {
    expect(formatShortcut(NOT_SET)).toBe('Not set');
    expect(matchesShortcut(ev({ key: 'none' }), NOT_SET)).toBe(false);
    setShortcutRecording(true);
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'k' }), 'ctrl+k')).toBe(false);
    setShortcutRecording(false);
  });
});

describe('[UX-1230-27] tab shortcuts', () => {
  it('has browser-safe, distinct defaults for new, close, next and previous tab', () => {
    const d = DEFAULT_SHORTCUTS as Record<string, string>;
    expect([d.newTab, d.closeTab, d.nextTab, d.prevTab]).toEqual(['alt+shift+n', 'alt+shift+w', 'alt+pagedown', 'alt+pageup']);
    for (const name of ['newTab', 'closeTab', 'nextTab', 'prevTab'] as const) expect(validateShortcut(d[name], name as any, {})).toBeNull();
  });
});
