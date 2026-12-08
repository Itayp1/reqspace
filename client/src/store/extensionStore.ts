import { create } from 'zustand';

interface ExtensionStore {
  /** Whether to show the "Install Reqspace Extension" download modal. */
  showDownloadModal: boolean;
  setShowDownloadModal: (show: boolean) => void;
  /** A request failed because the browser's CORS check blocked it: only then is the install banner shown. */
  corsFailed: boolean;
  setCorsFailed: (failed: boolean) => void;
}

export const useExtensionStore = create<ExtensionStore>((set) => ({
  showDownloadModal: false,
  setShowDownloadModal: (showDownloadModal) => set({ showDownloadModal }),
  corsFailed: false,
  setCorsFailed: (corsFailed) => set({ corsFailed }),
}));
