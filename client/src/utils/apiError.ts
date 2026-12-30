import { useToastStore } from '../store/toastStore';

/** The server's validation `issues[].message` (what the user must fix) when present, else its message, else the fallback. */
export function apiErrorMessage(err: any, fallback: string): string {
  const data = err?.response?.data;
  const issues: any[] = Array.isArray(data?.issues) ? data.issues : [];
  const text = issues.map((i) => i?.message).filter(Boolean).join('. ');
  return text || data?.message || fallback;
}

/**
 * The one way to say that an action failed: the server's message, else `fallback`, under `title`.
 * 401 and 403 stay silent here: the api interceptor already handles them (sign-out, its own toast).
 */
export function toastError(title: string, err: any, fallback = 'Try again.') {
  const status = err?.response?.status;
  if (status === 401 || status === 403 || err?.code === 'ERR_CANCELED') return;
  console.error(title, err);
  useToastStore.getState().addToast('error', apiErrorMessage(err, fallback), undefined, title);
}

/** The toast for a save that failed. No answer, or a gateway in front of a stopped server, is not the server refusing. */
export function saveErrorText(err: any): string {
  const status = err?.response?.status;
  if ([502, 503, 504].includes(status) || (err?.isAxiosError && !err.response)) return 'Not saved: can\'t reach the server. Your edits are kept.';
  const why = err?.response?.data?.message || err?.message;
  return why ? `Not saved: ${why}` : 'Not saved. Try again.';
}
