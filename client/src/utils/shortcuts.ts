export type ShortcutName = 'search' | 'save' | 'send' | 'validate' | 'validateResponse' | 'saveSnapshot' | 'objectToJson' | 'moveTabLeft' | 'moveTabRight';

export const DEFAULT_SHORTCUTS: Record<ShortcutName, string> = {
  search: 'ctrl+k',
  save: 'ctrl+s',
  send: 'ctrl+enter',
  validate: 'alt+shift+enter',
  // Free in the browser and in the desktop app's menus (Edit/View/Window roles use Ctrl/Cmd combos only).
  validateResponse: 'alt+shift+r',
  saveSnapshot: 'alt+shift+s',
  // Body editor, raw JSON only (Convert object to JSON). macOS ⌥⇧J gives a composed key: matched by e.code.
  objectToJson: 'alt+shift+j',
  // Move the focused (else the active) request tab. Not Ctrl+Shift+PgUp/PgDn: the browser moves its own tab with those.
  moveTabLeft: 'alt+shift+pageup',
  moveTabRight: 'alt+shift+pagedown',
};

/** Combos the browser handles itself before the page ever sees them (P3.7). */
const RESERVED = new Set([
  'ctrl+t', 'ctrl+w', 'ctrl+n', 'ctrl+shift+t', 'ctrl+shift+n', 'ctrl+shift+w',
  'ctrl+tab', 'ctrl+shift+tab', 'ctrl+l', 'ctrl+r', 'ctrl+f4', 'alt+f4', 'alt+left', 'alt+right',
  'f5', 'f11', 'f12', 'ctrl+shift+pageup', 'ctrl+shift+pagedown',
]);

const MODS = ['ctrl', 'meta', 'cmd', 'alt', 'shift'];

export interface ParsedShortcut { ctrl: boolean; alt: boolean; shift: boolean; key: string }

export function parseShortcut(raw: string): ParsedShortcut | null {
  const parts = raw.toLowerCase().replace(/\s+/g, '').split('+');
  const key = parts.pop() ?? '';
  if (!key || MODS.includes(key)) return null;
  const mods = new Set(parts);
  if (parts.length !== mods.size || [...mods].some((m) => !MODS.includes(m))) return null;
  return { ctrl: mods.has('ctrl') || mods.has('meta') || mods.has('cmd'), alt: mods.has('alt'), shift: mods.has('shift'), key };
}

export function normalizeShortcut(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, '').replace(/\b(meta|cmd)\b/g, 'ctrl');
}

/** Returns an error message, or null when the shortcut is acceptable. */
export function validateShortcut(raw: string, name: ShortcutName, current: Partial<Record<ShortcutName, string>>): string | null {
  const parsed = parseShortcut(raw);
  if (!parsed) return 'Invalid shortcut - use modifiers and a key, e.g. ctrl+k';
  const norm = normalizeShortcut(raw);
  if (RESERVED.has(norm)) return `${norm} is reserved by the browser - choose another shortcut`;
  for (const other of Object.keys(DEFAULT_SHORTCUTS) as ShortcutName[]) {
    if (other === name) continue;
    if (normalizeShortcut(current[other] || DEFAULT_SHORTCUTS[other]) === norm) {
      return `${norm} is already used by "${other}" - choose another shortcut`;
    }
  }
  return null;
}

export const isMacPlatform = (): boolean => /^Mac|iPhone|iPad/.test(typeof navigator === 'undefined' ? '' : (navigator.platform || navigator.userAgent || ''));

/** Display text of a stored binding ("ctrl+k"): ⌘K on macOS, Ctrl+K elsewhere. The stored value never changes. */
export function formatShortcut(binding: string, mac: boolean = isMacPlatform()): string {
  const parts = binding.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean);
  const key = parts.pop() ?? '';
  const MAC: Record<string, string> = { ctrl: '⌘', meta: '⌘', cmd: '⌘', shift: '⇧', alt: '⌥' };
  const WIN: Record<string, string> = { ctrl: 'Ctrl', meta: 'Ctrl', cmd: 'Ctrl', shift: 'Shift', alt: 'Alt' };
  const NAMED: Record<string, string> = { pageup: 'PgUp', pagedown: 'PgDn' };
  const k = key === 'enter' ? (mac ? '↵' : 'Enter') : NAMED[key] ? NAMED[key] : key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
  const mods = parts.map((m) => (mac ? MAC : WIN)[m] ?? m);
  if (mac) return [...mods.filter((m) => m !== '⌘'), ...mods.filter((m) => m === '⌘')].join('') + k;
  return [...mods, k].join('+');
}

export function matchesShortcut(e: KeyboardEvent, raw: string): boolean {
  const p = parseShortcut(raw);
  if (!p) return false;
  // With Alt (Option on macOS) e.key is the composed character (Alt+Shift+R gives ‰), and with a non-Latin
  // layout it is that script's letter (Hebrew Ctrl+S gives ד): a letter or digit then also matches by e.code.
  const code = /^Key([A-Z])$|^Digit(\d)$/.exec(e.code ?? '');
  const nonAscii = /[^\x00-\x7f]/.test(e.key ?? '');
  const byCode = !!code && (p.alt || nonAscii) && (code[1] ?? code[2]).toLowerCase() === p.key;
  return !!(e.ctrlKey || e.metaKey) === p.ctrl && !!e.altKey === p.alt && !!e.shiftKey === p.shift && ((e.key ?? '').toLowerCase() === p.key || byCode);
}
