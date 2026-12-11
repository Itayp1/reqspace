import { useCookieStore } from '../store/cookieStore';
import { getLocalProxyConfig, useSettingsStore } from '../store/settingsStore';
import { binaryBody, filePart } from './fileBody';
import { fileVariables, resolveAllVariables } from './variables';
import { fileBytes, useFileStore } from '../store/fileStore';
import { useEnvironmentStore } from '../store/environmentStore';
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
    files: () => fileVariables(collectionId, vars.iterationData, vars.localVariables),
    fileVarBytes: async (f) => {
      const blob = f.temp ? useFileStore.getState().temp[f.temp]?.file ?? null : await fileBytes(f).catch(() => null);
      if (f.temp) return blob && blob.arrayBuffer().then((b) => new Uint8Array(b), () => null);
      return blob && new Uint8Array(await blob.arrayBuffer());
    },
    maxVariableBytes: useFileStore.getState().limits.maxVariableBytes,
    envName: (({ environments, activeEnvironmentId }) => environments.find((e) => e._id === activeEnvironmentId)?.name)(useEnvironmentStore.getState()),
  };
}
