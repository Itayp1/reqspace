import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';

/** The server's public sign-in settings: null until they arrive; `failed` while the server can't be reached. */
export function useAuthConfig() {
  const [config, setConfig] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const load = useCallback(() => {
    setBusy(true);
    api.get('/auth/config')
      .then((res) => { setConfig(res.data); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  }, []);
  useEffect(load, [load]);
  return { config, failed, busy, retry: load };
}
