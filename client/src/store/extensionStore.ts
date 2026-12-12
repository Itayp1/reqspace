import { create } from 'zustand';

interface ExtensionStore {
  /** Whether to show the "Install Reqspace Extension" download modal. */
  showDownloadModal: boolean;
  /** Opened from Get app (not by a blocked request): the dialog then links to its lower sections. */
  openedFromGetApp: boolean;
  setShowDownloadModal: (show: boolean, fromGetApp?: boolean) => void;
  /** A request failed because the browser's CORS check blocked it: only then is the install banner shown. */
  corsFailed: boolean;
  setCorsFailed: (failed: boolean) => void;
}

export const useExtensionStore = create<ExtensionStore>((set) => ({
  showDownloadModal: false,
  openedFromGetApp: false,
  setShowDownloadModal: (showDownloadModal, fromGetApp = false) => set({ showDownloadModal, openedFromGetApp: showDownloadModal && fromGetApp }),
  corsFailed: false,
  setCorsFailed: (corsFailed) => set({ corsFailed }),
}));
