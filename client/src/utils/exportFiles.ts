/** The collection and environment files: the Export buttons of the tree, the environment tab and the runner. */
import api from '../api/axios';
import { useToastStore } from '../store/toastStore';
import { useCollectionStore } from '../store/collectionStore';
import { collectionExportName } from './runReport';
import { varsForServer } from './scriptVarWrites';
import { pickEnvSettings, type EnvSettings } from '../../../server/src/utils/envSettings';

/** Something loaded of this collection signs in with WS-Security (Postman has no such type). */
export function usesWsse(id: string): boolean {
  const { collections, foldersByCollection, requestsByFolder } = useCollectionStore.getState();
  // Folders and requests are listed under their parent: the collection or a folder.
  const uses = (x: any) => x?.auth?.type === 'wsse';
  const walk = (parent: string): boolean => {
    const requests = requestsByFolder[parent];
    const folders = foldersByCollection[parent];
    return (Array.isArray(requests) && requests.some(uses)) || (Array.isArray(folders) && folders.some((f) => uses(f) || walk(f._id)));
  };
  return uses(collections.find((c) => c._id === id)) || walk(id);
}

/** `withEnvs` false: the file does not name the collection's environments (the dialog's box is unticked). */
export async function exportCollection(id: string, name: string, canEdit: boolean, withEnvs = true) {
  try {
    const res = await api.get(`/collections/${id}/export`, { params: { includeSecrets: 'true' } });
    if (!withEnvs && res.data?._reqspace) {
      const { environments: _gone, ...rest } = res.data._reqspace;
      if (Object.keys(rest).length) res.data._reqspace = rest; else delete res.data._reqspace;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = collectionExportName(name);
    a.click();
    URL.revokeObjectURL(url);
    // The server leaves secrets out of a viewer's export.
    useToastStore.getState().addToast('success', canEdit ? `Exported “${name}”` : `Exported “${name}” without secrets (view-only access)`);
  } catch (err: any) {
    useToastStore.getState().addToast('error', err?.response?.data?.message || 'Export failed');
  }
}

/**
 * `quiet`: the caller says what was exported. `files`: the bytes of the file variables, by sha256 (base64), written
 * under `_reqSpace_files`; without them a file variable is exported by name only.
 */
export function exportEnvironment(name: string | undefined, variables: any[], isGlobal = false, quiet = false, files?: Record<string, { contentType: string; data: string }>, fileName?: string, settings?: EnvSettings) {
  const exportable = environmentFile(name, variables, isGlobal, files, settings);
  // A Blob and an object URL: a data: URL cannot hold megabytes of files.
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportable, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.setAttribute("href", url);
  a.setAttribute("download", fileName ?? `${name}.reqspace_environment.json`);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (!quiet) useToastStore.getState().addToast('success', `Exported “${name || 'Global'}”`);
}

/**
 * The environment (or Globals) file in Postman's format, so it opens there, runs under Newman (`-e` / `-g`) and comes
 * back through Import > File here.
 */
export function environmentFile(name: string | undefined, variables: any[], isGlobal = false, files?: Record<string, { contentType: string; data: string }>, settings?: EnvSettings) {
  const { color, askBeforeSend } = pickEnvSettings(settings);
  return {
    id: crypto.randomUUID(),
    name: name || 'Globals',
    // What scripts wrote is not exported: the saved values are.
    values: varsForServer(variables).filter(v => v.key).map(v => (v.type === 'file' ? {
      // A file variable: what it is, never its bytes. The sha256 points into `_reqSpace_files` when files are included.
      key: v.key, value: '', type: 'file', enabled: v.enabled !== false,
      file: { name: v.file?.name ?? '', size: v.file?.size ?? 0, contentType: v.file?.contentType ?? 'application/octet-stream', mode: v.file?.mode ?? 'base64', ...(files && v.file?.sha256 ? { sha256: v.file.sha256 } : {}) },
    } : {
      key: v.key,
      // Same precedence as resolution: an empty current value falls back to the initial one.
      // A secret never leaves in a file: its value is left empty (the runner passes it with --env-var).
      value: v.isSecret ? '' : v.currentValue || v.initialValue || v.value || '',
      type: v.isSecret ? 'secret' : 'default',
      enabled: v.enabled !== false,
    })),
    // Newman reads -g as globals and Postman imports it into Globals.
    _postman_variable_scope: isGlobal ? 'globals' : 'environment',
    // A Globals export comes back into Globals.
    _reqSpace_variable_scope: isGlobal ? 'globals' : 'environment',
    ...(files ? { _reqSpace_files: files } : {}),
    ...(color ? { _reqSpace_color: color } : {}),
    ...(askBeforeSend ? { _reqSpace_askBeforeSend: askBeforeSend } : {}),
  };
}
