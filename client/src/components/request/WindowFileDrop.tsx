import { useEffect, useState } from 'react';
import { useAuthStore } from '../../store/authStore';
import { useRequestStore } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';
import { openFileDialog } from './FileDialog';
import { IMPORT_DROP_MAX, importableName, isImportFile } from '../../utils/importable';

const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');

/**
 * A file dropped on the app window, outside a drop zone: the file dialog asks how to keep it and puts it where it
 * fits in the open request. A drop zone (a file field, an import box) has already taken the event by then.
 * A .json / .yaml file whose content Import takes (a collection, an environment, OpenAPI) opens Import instead.
 */
export function WindowFileDrop() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const mine = (e: DragEvent) => hasFiles(e) && !!useAuthStore.getState().user && !document.querySelector('[data-modal-overlay]');
    const onOver = (e: DragEvent) => {
      if (!mine(e)) return;
      // A zone under the pointer called preventDefault: it shows its own state.
      if (e.defaultPrevented) { setOver(false); return; }
      e.preventDefault();
      setOver(true);
    };
    const onLeave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const onDrop = async (e: DragEvent) => {
      setOver(false);
      if (!hasFiles(e) || !useAuthStore.getState().user || e.defaultPrevented || (e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      const files = Array.from(e.dataTransfer!.files);
      const modal = !!document.querySelector('[data-modal-overlay]');
      // A .json / .yaml file may be for Import: its content decides (read once, and only up to a sane size).
      const maybe = files.filter((f) => importableName(f.name) && f.size <= IMPORT_DROP_MAX);
      if (!files.length || (modal && !maybe.length)) return;
      e.preventDefault();
      if (maybe.length) {
        const good = (await Promise.all(maybe.map(async (f) => ((await isImportFile(f)) ? f : null)))).filter((f): f is File => !!f);
        // The sidebar opens Import with them (it cancels the event), unless this user cannot import here.
        if (good.length && !window.dispatchEvent(new CustomEvent('reqspace:import-files', { detail: good, cancelable: true }))) return;
        if (modal) return;
      }
      const file = files[0];
      const { activeWorkspace, user } = useAuthStore.getState();
      if (activeWorkspace && !['editor', 'owner'].includes(activeWorkspace.myRole) && !user?.isSuperAdmin) {
        useToastStore.getState().addToast('error', 'Viewers cannot save files in this workspace.', undefined, 'Not saved');
        return;
      }
      const r = useRequestStore.getState().activeRequest as any;
      const inRequest = !!r && (!r.tabType || r.tabType === 'request');
      openFileDialog(file, file.name, { how: inRequest ? 'temp' : 'var' });
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => { window.removeEventListener('dragover', onOver); window.removeEventListener('dragleave', onLeave); window.removeEventListener('drop', onDrop); };
  }, []);
  return over ? (
    <div data-testid="window-drop-overlay" className="fixed inset-0 z-[90] pointer-events-none flex items-center justify-center bg-primary/10 border-4 border-dashed border-primary">
      <span className="rounded-lg bg-background border border-border shadow-xl px-6 py-3 text-base font-medium text-text">Drop the file to use it</span>
    </div>
  ) : null;
}
