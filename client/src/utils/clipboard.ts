import { useToastStore } from '../store/toastStore';

export const COPY_FAILED = 'Could not copy. Select the text and copy it yourself.';

/**
 * Copies `text`, and says so when it could not (plain http, a blocked clipboard), so nobody pastes an old
 * value. Show "Copied" only when this resolves to true.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    useToastStore.getState().addToast('error', COPY_FAILED);
    return false;
  }
}
