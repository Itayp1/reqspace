export type ShortcutName = 'search' | 'save' | 'send' | 'validate' | 'validateResponse' | 'saveSnapshot' | 'addTest' | 'objectToJson' | 'moveTabLeft' | 'moveTabRight' | 'newTab' | 'closeTab' | 'nextTab' | 'prevTab';

export const DEFAULT_SHORTCUTS: Record<ShortcutName, string> = {
  search: 'ctrl+k',
  save: 'ctrl+s',
  send: 'ctrl+enter',
  validate: 'alt+shift+enter',
  // Free in the browser and in the desktop app's menus (Edit/View/Window roles use Ctrl/Cmd combos only).
  validateResponse: 'alt+shift+r',
  saveSnapshot: 'alt+shift+s',
  // Add a test for the value the cursor is on in the response. No browser or desktop menu uses it.
  addTest: 'alt+shift+e',
  // Body editor, raw JSON only (Convert object to JSON). macOS ⌥⇧J gives a composed key: matched by e.code.
  objectToJson: 'alt+shift+j',
  // Move the focused (else the active) request tab. Not Ctrl+Shift+PgUp/PgDn: the browser moves its own tab with those.
  moveTabLeft: 'alt+shift+pageup',
  moveTabRight: 'alt+shift+pagedown',
  // The browser keeps Ctrl+T / W / Tab for its own tabs, and Alt+Shift+T for its toolbar.
  newTab: 'alt+shift+n',
  closeTab: 'alt+shift+w',
  nextTab: 'alt+pagedown',
  prevTab: 'alt+pageup',
};

export const SHORTCUT_LABELS: Record<ShortcutName, string> = { search: 'Global search', save: 'Save request', send: 'Send request', validate: 'Validate against WSDL', validateResponse: 'Validate the response', saveSnapshot: 'Save response', addTest: 'Add test from the response', objectToJson: 'Convert object to JSON', moveTabLeft: 'Move tab left', moveTabRight: 'Move tab right', newTab: 'New tab', closeTab: 'Close tab', nextTab: 'Next tab', prevTab: 'Previous tab' };

/** A removed shortcut. Stored as its own value: an empty string would bring the default back. */
export const NOT_SET = 'none';

/** Combos the browser handles itself before the page ever sees them (P3.7). */
const RESERVED = new Set([
  'ctrl+t', 'ctrl+w', 'ctrl+n', 'ctrl+shift+t', 'ctrl+shift+n', 'ctrl+shift+w',
  'ctrl+tab', 'ctrl+shift+tab', 'ctrl+l', 'ctrl+r', 'ctrl+f4', 'alt+f4', 'alt+left', 'alt+right', 'alt+arrowleft', 'alt+arrowright',
  'f5', 'f11', 'f12', 'ctrl+shift+pageup', 'ctrl+shift+pagedown',
]);

/** Copy, paste, cut, select all, undo and redo stay what they are in every text field. */
const EDITING = new Set(['ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+a', 'ctrl+z', 'ctrl+shift+z', 'ctrl+y']);

const MODS = ['ctrl', 'meta', 'cmd', 'alt', 'shift'];

export interface ParsedShortcut { ctrl: boolean; alt: boolean; shift: boolean; key: string }

export function parseShortcut(raw: string): ParsedShortcut | null {
  const parts = raw.toLowerCase().replace(/\s+/g, '').split('+');
  const key = parts.pop() ?? '';
  if (!key || key === NOT_SET || MODS.includes(key)) return null;
  const mods = new Set(parts);
  if (parts.length !== mods.size || [...mods].some((m) => !MODS.includes(m))) return null;
  return { ctrl: mods.has('ctrl') || mods.has('meta') || mods.has('cmd'), alt: mods.has('alt'), shift: mods.has('shift'), key };
}

/** One spelling per combination (ctrl, alt, shift, key), so that two stored values can be compared. */
export function normalizeShortcut(raw: string): string {
  const p = parseShortcut(raw);
  if (!p) return raw.toLowerCase().replace(/\s+/g, '');
  return [p.ctrl && 'ctrl', p.alt && 'alt', p.shift && 'shift', p.key].filter(Boolean).join('+');
}

/** Returns why a shortcut cannot be used, or null when it can. */
export function validateShortcut(raw: string, name: ShortcutName, current: Partial<Record<ShortcutName, string>>, mac: boolean = isMacPlatform()): string | null {
  const parsed = parseShortcut(raw);
  if (!parsed || (!parsed.ctrl && !parsed.alt)) {
    return `Hold ${mac ? '⌘ or ⌥' : 'Ctrl or Alt'} with the key. Without it, the shortcut would run while you type.`;
  }
  const norm = normalizeShortcut(raw);
  const keys = formatShortcut(norm, mac);
  if (EDITING.has(norm)) return `${keys} is used for editing text. Choose another one.`;
  if (RESERVED.has(norm)) return `${keys} is used by the browser. Choose another one.`;
  for (const other of Object.keys(DEFAULT_SHORTCUTS) as ShortcutName[]) {
    if (other !== name && normalizeShortcut(current[other] || DEFAULT_SHORTCUTS[other]) === norm) {
      return `${keys} is already used by “${SHORTCUT_LABELS[other]}”.`;
    }
  }
  return null;
}

/** The key's name as a shortcut stores it. */
const keyName = (key: string) => (key === ' ' ? 'space' : key === '+' ? 'plus' : key.toLowerCase());

/** The letter or digit of the physical key, whatever the keyboard layout types with it. */
const physicalKey = (code: string | undefined) => {
  const m = /^Key([A-Z])$|^Digit(\d)$/.exec(code ?? '');
  return m ? { key: (m[1] ?? m[2]).toLowerCase(), digit: m[2] !== undefined } : null;
};

/**
 * What a key press is saved as; null while only modifier keys are down. The physical key is taken only where
 * matchesShortcut also looks at it, so a Latin layout (AZERTY, Dvorak) keeps its own letters.
 */
export function shortcutFromEvent(e: KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return null;
  const physical = physicalKey(e.code);
  const byCode = physical && (e.altKey || /[^\x00-\x7f]/.test(e.key) || (e.shiftKey && physical.digit));
  return [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', byCode ? physical!.key : keyName(e.key)].filter(Boolean).join('+');
}

/** While a new shortcut is being recorded, the keys belong to the recorder: none of the app's shortcuts fires. */
let recording = false;
export const setShortcutRecording = (on: boolean) => { recording = on; };

export const isMacPlatform = (): boolean => /^Mac|iPhone|iPad/.test(typeof navigator === 'undefined' ? '' : (navigator.platform || navigator.userAgent || ''));

/** Display text of a stored binding ("ctrl+k"): ⌘K on macOS, Ctrl+K elsewhere. The stored value never changes. */
export function formatShortcut(binding: string, mac: boolean = isMacPlatform()): string {
  if (binding === NOT_SET) return 'Not set';
  const parts = binding.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean);
  const key = parts.pop() ?? '';
  const MAC: Record<string, string> = { ctrl: '⌘', meta: '⌘', cmd: '⌘', shift: '⇧', alt: '⌥' };
  const WIN: Record<string, string> = { ctrl: 'Ctrl', meta: 'Ctrl', cmd: 'Ctrl', shift: 'Shift', alt: 'Alt' };
  const NAMED: Record<string, string> = { pageup: 'PgUp', pagedown: 'PgDn', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', plus: '+' };
  const k = key === 'enter' ? (mac ? '↵' : 'Enter') : NAMED[key] ? NAMED[key] : key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
  const mods = parts.map((m) => (mac ? MAC : WIN)[m] ?? m);
  if (mac) return [...mods.filter((m) => m !== '⌘'), ...mods.filter((m) => m === '⌘')].join('') + k;
  return [...mods, k].join('+');
}

export function matchesShortcut(e: KeyboardEvent, raw: string): boolean {
  const p = parseShortcut(raw);
  if (!p || recording) return false;
  // With Alt (Option on macOS) e.key is the composed character (Alt+Shift+R gives ‰), with a non-Latin layout it
  // is that script's letter (Hebrew Ctrl+S gives ד), and Shift turns a digit into a sign: those also match by e.code.
  const physical = physicalKey(e.code);
  const nonAscii = /[^\x00-\x7f]/.test(e.key ?? '');
  const byCode = !!physical && (p.alt || nonAscii || (p.shift && physical.digit)) && physical.key === p.key;
  return !!(e.ctrlKey || e.metaKey) === p.ctrl && !!e.altKey === p.alt && !!e.shiftKey === p.shift && (keyName(e.key ?? '') === p.key || byCode);
}
