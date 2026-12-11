import { useRequestStore, type KeyValueItem } from '../store/requestStore';
import { useToastStore } from '../store/toastStore';
import { useFileStore } from '../store/fileStore';
import { camelName } from './saveVariable';
import { insertInBody, undoBody, type TextRange } from './bodyInsert';

export const saveRequestAction = { label: 'Save the request', run: () => window.dispatchEvent(new Event('reqspace:save-request')) };

/** "Open Globals" of an empty file list: the Globals tab, with its Add variable menu open. */
export const addMenuWanted = { on: false };
export function openGlobalsToAdd() {
  addMenuWanted.on = true;
  useRequestStore.getState().openEnvironmentTab('global', 'Globals (Common)');
  setTimeout(() => window.dispatchEvent(new Event('reqspace:add-variable-menu')), 0);
}

/** The request a file can go into: an open HTTP request tab with a body. */
const target = () => {
  const r = useRequestStore.getState().activeRequest as any;
  return r && (!r.tabType || r.tabType === 'request') ? r : null;
};
/** For the buttons that say where a file will go: the open request's name, when it has a body that takes one. */
export const fitsRequest = (): string | null => { const r = target(); return r && ['raw', 'form-data', 'binary'].includes(r.body?.mode) ? r.name || 'Untitled request' : null; };

/**
 * Puts the file variable `key` where it fits in the open request: a text body at the caret (or over `range`), the
 * first empty form-data File row (or a new one), or the binary body. No place for it: `{{key}}` goes to the
 * clipboard. `say`: also tell what changed (the callers that have no toast of their own).
 */
export function useInActiveRequest(key: string, file?: { name?: string; size?: number }, opts: { say?: boolean; range?: TextRange } = {}): boolean {
  const st = useRequestStore.getState();
  const toast = useToastStore.getState().addToast;
  const r = target();
  const name = r?.name || 'Untitled request';
  const tooBigForText = (file?.size ?? 0) > useFileStore.getState().limits.maxVariableBytes;
  if (r?.body?.mode === 'raw' && !tooBigForText) {
    const line = insertInBody(`{{${key}}}`, opts.range);
    if (opts.say) toast('success', `Inserted {{${key}}} in "${name}", line ${line}`, { label: 'Undo', run: undoBody });
    return true;
  }
  if (r?.body?.mode === 'form-data') {
    const rows: KeyValueItem[] = [...(r.body.formData ?? [])];
    let i = rows.findIndex((x) => x.type === 'file' && !x.value && !x.var && !x.sha256 && !x.fileId);
    if (i < 0) { rows.push({ key: camelName(file?.name || key.replace(/^temp\./, '')), value: '', enabled: true, type: 'file' }); i = rows.length - 1; }
    rows[i] = { key: rows[i].key, description: rows[i].description, enabled: true, type: 'file', value: '', var: key };
    st.updateActiveRequest({ body: { ...r.body, formData: rows } });
    if (opts.say) toast('success', `In "${name}".`, undefined, `{{${key}}} is now the file of "${rows[i].key}"`);
    return true;
  }
  if (r?.body?.mode === 'binary' || r?.body?.mode === 'raw') {
    // A file too big for a text body: it becomes the binary body, the raw text is kept.
    st.updateActiveRequest({ body: { ...r.body, mode: 'binary', binary: { var: key } } });
    if (opts.say) toast('success', `Of "${name}".`, undefined, `{{${key}}} is now the binary body`);
    return true;
  }
  void navigator.clipboard?.writeText?.(`{{${key}}}`)?.catch(() => {});
  toast('success', `${r ? 'This request has no body to put it in.' : 'No request is open.'} Paste it in a body, or pick it under Choose file in a file field.`, undefined, `Copied {{${key}}} to the clipboard`);
  return false;
}
