/** The collection and environment files: the Export buttons of the tree, the environment tab and the runner. */
import api from '../api/axios';
import { useToastStore } from '../store/toastStore';

export async function exportCollection(id: string, name: string, canEdit: boolean) {
  try {
    const res = await api.get(`/collections/${id}/export`, { params: { includeSecrets: 'true' } });
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name.replace(/\s+/g, '_')}.reqSpace_collection.json`;
    a.click();
    URL.revokeObjectURL(url);
    // The server leaves secrets out of a viewer's export.
    useToastStore.getState().addToast('success', canEdit ? `Exported “${name}”` : `Exported “${name}” without secrets (view-only access)`);
  } catch (err: any) {
    useToastStore.getState().addToast('error', err?.response?.data?.message || 'Export failed');
  }
}

export function exportEnvironment(name: string | undefined, variables: any[]) {
  // Postman's environment format, so the file opens there and comes back
  // through Import > File here.
  const exportable = {
    name: name || 'Globals',
    values: variables.filter(v => v.key).map(v => ({
      key: v.key,
      // Same precedence as resolution: an empty current value falls back to the initial one.
      value: v.currentValue || v.initialValue || v.value || '',
      type: v.isSecret ? 'secret' : 'default',
      enabled: v.enabled !== false,
    })),
    _postman_variable_scope: 'environment',
    _reqSpace_variable_scope: 'environment',
  };
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportable, null, 2));
  const a = document.createElement('a');
  a.setAttribute("href", dataStr);
  a.setAttribute("download", `${name}.reqspace_environment.json`);
  document.body.appendChild(a);
  a.click();
  a.remove();
  useToastStore.getState().addToast('success', `Exported “${name || 'Globals'}”`);
}
