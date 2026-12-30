/** Environment color and "ask before sending" (environment-color-spec): the names and the one rule, for every screen. */
import { ENV_COLORS, type AskMode, type EnvColor } from '../../../server/src/utils/envSettings';
import { resolveText, scopeValues, varMap } from './varScopes';
import { scopeLists } from './variables';

export { ENV_COLORS, ASK_MODES, pickEnvSettings, type AskMode, type EnvColor, type EnvSettings } from '../../../server/src/utils/envSettings';

type Env = { color?: string | null; askBeforeSend?: string | null } | null | undefined;

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const colorOf = (env: Env): EnvColor | null => (ENV_COLORS as readonly string[]).includes(env?.color ?? '') ? env!.color as EnvColor : null;
export const colorName = (env: Env) => { const c = colorOf(env); return c ? cap(c) : 'No color'; };
/** The classes of a colored line on top of a bar or dialog (nothing without a color). */
export const envLine = (env: Env) => { const c = colorOf(env); return c ? `ec-${c} env-line` : ''; };

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
export const changesData = (method: string) => !SAFE_METHODS.includes(method.toUpperCase());
export const asksBefore = (env: Env, method: string) => env?.askBeforeSend === 'all' || (env?.askBeforeSend === 'changes' && changesData(method));
export const asks = (env: Env) => env?.askBeforeSend === 'all' || env?.askBeforeSend === 'changes';

export const askText = (mode: AskMode | string | null | undefined) =>
  mode === 'all' ? 'Asks before every request' : mode === 'changes' ? 'Asks before POST, PUT, PATCH and DELETE' : 'Never asks before sending';

export const looksProduction = (name: string) => /(^|[^a-z])(prod|production|live)([^a-z]|$)/i.test(name);

const HIDDEN = '••••••';
/** The address with the variables filled in as they are now; a secret variable shows as dots. */
export function shownAddress(url: string, collectionId?: string): string {
  const scopes = scopeLists(collectionId);
  const hide = (list?: any[]) => list?.map((v) => (v.type === 'secret' || v.isSecret ? { ...v, value: HIDDEN, initialValue: HIDDEN, currentValue: HIDDEN } : v));
  return resolveText(url || '', varMap(scopeValues({ global: hide(scopes.global), environment: hide(scopes.environment), collection: hide(scopes.collection), profile: hide(scopes.profile) })), { url: true, onWarn: () => {} });
}
