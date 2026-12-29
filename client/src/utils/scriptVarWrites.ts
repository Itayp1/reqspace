/**
 * Script writes on environment and globals variables. They change the variables in the app only: every row a
 * script touched remembers its stored state (`scriptOriginal`, null for a row the script added) and what the
 * script wrote (`scriptValue`). varsForServer() puts the stored state back on every save, unless the user changed
 * the row after the script, so an imported script cannot silently plant or wipe a shared value.
 */
const UNSET = '\u0000unset';

const stored = (v: any) => {
  if (v.scriptOriginal !== undefined) return v.scriptOriginal;
  const { scriptOriginal: _o, scriptValue: _v, ...row } = v;
  return row;
};

/** Stored values are text: a number or object a script set is kept as its text (an object as JSON). */
const asText = (value: any): string => (value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value));

/** Is `key` one of the user's own Personal variables (turned on)? Then a script's write to it, in any scope, is Personal. */
export const isPersonal = (profile: any[] | undefined, key: string) => !!profile?.some((v) => v.key === key && v.enabled);

/** A script's set or unset of a Personal variable. Unset empties it: the row stays, so the next set is Personal too. */
export function writtenPersonal(profile: any[], w: { action: string; key: string; value?: any }): any[] {
  const value = w.action === 'set' ? asText(w.value) : '';
  return profile.map((v) => (v.key !== w.key || !v.enabled || String(v.value ?? v.currentValue ?? '') === value ? v : { ...v, value, setByScript: true }));
}

/** Drops what a script wrote on Personal since `before`. A row the user edited meanwhile stays. */
export function undoPersonal(before: any[], now: any[]): any[] {
  return now.map((v) => {
    const was = v.setByScript && before.find((b) => b.key === v.key);
    return was && (was.value !== v.value || !was.setByScript) ? { ...v, value: was.value, setByScript: was.setByScript } : v;
  });
}

/** One environment or globals write on the variable list. */
export function writtenVariables(vars: any[], w: { action: string; key: string; value?: any }): any[] {
  if (w.action === 'clear') return vars.reduce((acc, v) => writtenVariables(acc, { action: 'unset', key: v.key }), vars);
  if (w.action === 'unset') {
    return vars.flatMap((v) => {
      if (v.key !== w.key) return [v];
      if (v.scriptOriginal === null) return []; // added by a script: gone
      return [{ ...v, enabled: false, scriptOriginal: stored(v), scriptValue: UNSET }];
    });
  }
  // pm.environment.set('id', 70): the next request's pm.environment.get / {{id}} read '70', never the raw value.
  const value = asText(w.value);
  if (vars.some((v) => v.key === w.key)) {
    return vars.map((v) => {
      if (v.key !== w.key) return v;
      // A script write on a file variable turns it into a text variable (in the app; the save keeps the file).
      const row = v.type === 'file' ? { key: v.key, initialValue: '', currentValue: value, isSecret: false, enabled: true } : { ...v, currentValue: value, enabled: true };
      return { ...row, scriptOriginal: stored(v), scriptValue: String(value) };
    });
  }
  return [...vars, { key: w.key, initialValue: '', currentValue: String(value), isSecret: false, enabled: true, scriptOriginal: null, scriptValue: String(value) }];
}

/** The variable list as it may be saved: what scripts changed goes back to the stored state, unless the user changed it since. */
export function varsForServer(vars: any[]): any[] {
  return vars.flatMap((v) => {
    if (!v || v.scriptOriginal === undefined) return [v];
    const { scriptOriginal, scriptValue, ...row } = v;
    const sameInitial = row.initialValue === (scriptOriginal === null ? '' : scriptOriginal.initialValue);
    const untouched = scriptValue === UNSET ? row.enabled === false : String(row.currentValue) === scriptValue && sameInitial;
    if (!untouched) return [row];
    return scriptOriginal === null ? [] : [scriptOriginal];
  });
}

/** Is the row's value in force one a script wrote (not saved, not the user's)? A hand edit or a reload ends that. */
export const isScriptValue = (v: any): boolean =>
  v.scriptOriginal !== undefined && !!v.currentValue && String(v.currentValue) === v.scriptValue && v.currentValue !== v.scriptOriginal?.currentValue;

/** Undoes what a script wrote on a list: `before` is the list from before it ran. Rows reloaded meanwhile stay. */
export function undoScriptWrites(before: any[], now: any[]): any[] {
  if (now === before) return now;
  const reloaded = (b: any) => now.find((v) => v.key === b.key && v !== b && v.scriptOriginal === undefined);
  return [...before.map((b) => reloaded(b) ?? b), ...now.filter((v) => v.scriptOriginal === undefined && !before.some((b) => b.key === v.key))];
}
