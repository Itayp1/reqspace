import { describe, it, expect } from 'vitest';
import { validateShortcut, matchesShortcut, parseShortcut, formatShortcut, DEFAULT_SHORTCUTS } from './shortcuts';

const ev = (init: Partial<KeyboardEvent>) => init as KeyboardEvent;

describe('shortcuts', () => {
  it('rejects browser-reserved combos (P3.7)', () => {
    expect(validateShortcut('ctrl+t', 'search', {})).toMatch(/reserved/);
    expect(validateShortcut('Ctrl+W', 'save', {})).toMatch(/reserved/);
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
    expect(validateShortcut('ctrl+shift+pageup', 'moveTabLeft', {})).toMatch(/reserved/);
    expect(validateShortcut('ctrl+shift+pagedown', 'moveTabRight', {})).toMatch(/reserved/);
    expect(formatShortcut('alt+shift+pageup', true)).toBe('⌥⇧PgUp');
    expect(formatShortcut('alt+shift+pagedown', false)).toBe('Alt+Shift+PgDn');
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'PageDown', code: 'PageDown' }), 'alt+shift+pagedown')).toBe(true);
    expect(matchesShortcut(ev({ altKey: true, shiftKey: true, key: 'PageUp', code: 'PageUp' }), 'alt+shift+pagedown')).toBe(false);
  });
});
