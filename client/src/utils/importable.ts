/**
 * A .json / .yaml / .yml file dropped on the window: does its content look like something Import takes
 * (OpenAPI / Swagger, a Postman or reqSpace collection, an environment or Globals file)? Anything else is just a file.
 */
export const IMPORT_DROP_MAX = 20 * 1024 * 1024;
export const importableName = (name: string) => /\.(json|ya?ml)$/i.test(name);

export function looksImportable(parsed: any): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (parsed.openapi || parsed.swagger) return true;
  if (parsed._postman_variable_scope || parsed._reqSpace_variable_scope) return true;
  const c = parsed.collection && typeof parsed.collection === 'object' ? parsed.collection : parsed;
  const info = c.info && typeof c.info === 'object' ? c.info : null;
  if (Array.isArray(c.item) && (info || c.item.some((x: any) => x && typeof x === 'object' && (x.request || Array.isArray(x.item))))) return true;
  if (info && (info._postman_id || /postman/i.test(String(info.schema ?? '')))) return true;
  // An environment file without the scope mark: a name and rows of { key, … }.
  const rows = parsed.values ?? parsed.variables;
  return typeof parsed.name === 'string' && Array.isArray(rows) && rows.every((r: any) => r && typeof r === 'object' && typeof r.key === 'string');
}

/** Reads the file once (only a .json / .yaml / .yml up to `IMPORT_DROP_MAX`) and says whether Import takes it. */
export async function isImportFile(file: File): Promise<boolean> {
  if (!importableName(file.name) || file.size > IMPORT_DROP_MAX) return false;
  try {
    const text = await file.text();
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { parsed = (await import('js-yaml')).load(text); }
    return looksImportable(parsed);
  } catch {
    return false;
  }
}
