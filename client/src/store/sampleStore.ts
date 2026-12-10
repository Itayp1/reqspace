import { create } from 'zustand';
import api from '../api/axios';
import { useToastStore } from './toastStore';
import type { ResponseData } from './requestStore';

/** A sample response built from the WSDL (GET /schemas/:id/sample). Shown instead of the real response; never sent, never in history. */
export interface SampleResponse {
  status: number;
  statusText: string;
  contentType: string;
  body: string;
  element: string | null;
  label: string;
  message: string;
  schemaName: string;
  variants: { value: string; label: string }[];
}

interface State {
  byTab: Record<string, { sample?: SampleResponse; loading: boolean; variant: string }>;
  show: (tabId: string, link: { id: string; operation: string }, variant?: string) => Promise<SampleResponse | null>;
  close: (tabId: string) => void;
}

export const useSampleStore = create<State>((set, get) => ({
  byTab: {},
  show: async (tabId, link, variant = 'output') => {
    set((s) => ({ byTab: { ...s.byTab, [tabId]: { ...s.byTab[tabId], loading: true, variant } } }));
    try {
      const res = await api.get(`/schemas/${link.id}/sample`, { params: { operation: link.operation, message: variant } });
      if (get().byTab[tabId]?.variant !== variant) return null; // another variant was picked meanwhile
      set((s) => ({ byTab: { ...s.byTab, [tabId]: { sample: res.data, loading: false, variant } } }));
      return res.data as SampleResponse;
    } catch (e: any) {
      set((s) => { const { [tabId]: _gone, ...rest } = s.byTab; return { byTab: rest }; });
      useToastStore.getState().addToast('error', e?.response?.data?.message || 'The sample response could not be built');
      return null;
    }
  },
  close: (tabId) => set((s) => { const { [tabId]: _gone, ...rest } = s.byTab; return { byTab: rest }; }),
}));

/** The sample as a response the viewer can show. */
export const sampleAsResponse = (s: SampleResponse): ResponseData => ({
  status: s.status, statusText: s.statusText, headers: { 'content-type': s.contentType }, body: s.body,
  responseTime: 0, size: new Blob([s.body]).size,
});
