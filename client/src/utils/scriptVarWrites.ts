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
  // Stored values are text: a number or object a script set (pm.environment.set('id', 70)) is kept as its text, so the
  // next request's pm.environment.get / {{id}} read '70' (an object as JSON), never the raw value.
  const value = typeof w.value === 'string' ? w.value : w.value !== null && typeof w.value === 'object' ? JSON.stringify(w.value) : String(w.value);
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
