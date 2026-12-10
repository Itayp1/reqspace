import { useCookieStore } from '../store/cookieStore';
import { getLocalProxyConfig, useSettingsStore } from '../store/settingsStore';
import { binaryBody, filePart } from './fileBody';
import { resolveAllVariables } from './variables';
import type { PrepareContext } from './prepareRequest';

type FromCaller = Pick<PrepareContext, 'collection' | 'folders' | 'mods' | 'scriptHeaders'>;

/** The app's side of prepareRequest: variables, settings, cookie jar, proxy and files from the stores. */
export function appRequestContext(
  collectionId: string | undefined,
  from: FromCaller,
  vars: { iterationData?: Record<string, any>; localVariables?: Map<string, string> } = {},
): PrepareContext {
  return {
    ...from,
    resolve: (text, opts) => resolveAllVariables(text, collectionId, vars.iterationData, vars.localVariables, opts),
    settings: useSettingsStore.getState().settings,
    cookiesForUrl: (url) => useCookieStore.getState().getCookiesHeaderForUrl(url),
    localProxy: getLocalProxyConfig(),
    filePart,
    binaryBody,
  };
}
