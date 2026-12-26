import { create } from 'zustand';

interface ExtensionStore {
  /** Whether to show the "Install Reqspace Extension" download modal. */
  showDownloadModal: boolean;
  /** Opened from Get app (not by a blocked request): the dialog then links to its lower sections. */
  openedFromGetApp: boolean;
  setShowDownloadModal: (show: boolean, fromGetApp?: boolean) => void;
  /** A blocked request: the dialog opens the first time only, for people who cannot install anything (UX-N7). */
  offerDownload: () => void;
  /** A request failed because the browser's CORS check blocked it: only then is the install banner shown. */
  corsFailed: boolean;
  setCorsFailed: (failed: boolean) => void;
}

export const useExtensionStore = create<ExtensionStore>((set) => ({
  showDownloadModal: false,
  openedFromGetApp: false,
  setShowDownloadModal: (showDownloadModal, fromGetApp = false) => set({ showDownloadModal, openedFromGetApp: showDownloadModal && fromGetApp }),
  offerDownload: () => {
    if (sessionStorage.getItem('reqspace.downloadOffered')) return;
    sessionStorage.setItem('reqspace.downloadOffered', '1');
    set({ showDownloadModal: true, openedFromGetApp: false });
  },
  corsFailed: false,
  setCorsFailed: (corsFailed) => set({ corsFailed }),
}));
