import { hasFileRows, startEnvironmentImport, fileSettings } from '../environment/EnvTransfer';
import { useExtensionStore } from '../../store/extensionStore';
import { renameAttached } from '../../utils/collectionEnvironments';
import { revealCollection } from './CollectionExplorer';
import { Button } from '../ui/Button';
import { Tabs } from '../ui/Tabs';
import { FilePicker } from '../common/FilePicker';
import { useEscape } from '../../hooks/useEscape';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { X, UploadCloud, FileUp, Braces, Terminal, FileText, FileCode, TriangleAlert, Info, CircleCheck, FilePlus } from 'lucide-react';
import * as yaml from 'js-yaml';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useIsGuest } from '../../utils/guestMode';
import { LockPanel } from '../common/GuestLock';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { sameNameNote, slotProblem, collectWsdlBundle, planWsdlBundle, decodeXmlBytes, isLocalAddress, matchRemoteExtras, remoteFileName, nameForImport } from '../../utils/wsdlBundle';

// Follows an internal `#/a/b` reference. External refs are never fetched (no
// SSRF, no hanging): they resolve to undefined and the caller falls back.
function resolveRef(doc: any, node: any, seen: Set<string> = new Set()): any {
  while (node && typeof node === 'object' && typeof node.$ref === 'string') {
    const ref: string = node.$ref;
    if (!ref.startsWith('#/') || seen.has(ref)) return undefined;
    seen.add(ref);
    node = ref.slice(2).split('/').reduce((cur: any, part) => (
      cur == null ? undefined : cur[decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~')]
    ), doc);
  }
  return node;
}

function generateSampleFromSchema(schema: any, doc: any = null, stack: string[] = []): any {
  if (!schema) return {};
  if (typeof schema.$ref === 'string') {
    // A schema that refers back to one being expanded is a cycle: cut it off.
    if (stack.includes(schema.$ref)) return {};
    const target = resolveRef(doc, schema);
    return target ? generateSampleFromSchema(target, doc, [...stack, schema.$ref]) : {};
  }
  if (Array.isArray(schema.allOf)) {
    return Object.assign({}, ...schema.allOf.map((s: any) => generateSampleFromSchema(s, doc, stack)));
  }
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.type === 'object' || schema.properties) {
    const res: Record<string, any> = {};
    if (schema.properties) {
      for (const [key, val] of Object.entries<any>(schema.properties)) {
        res[key] = generateSampleFromSchema(val, doc, stack);
      }
    }
    return res;
  }
  if (schema.type === 'array') {
    return schema.items ? [generateSampleFromSchema(schema.items, doc, stack)] : [];
  }
  if (schema.type === 'string') {
    if (schema.format === 'email') return 'user@example.com';
    if (schema.format === 'date-time') return new Date().toISOString();
    return 'string';
  }
  if (schema.type === 'integer' || schema.type === 'number') return 0;
  if (schema.type === 'boolean') return true;
  return null;
}

// Maps the operation's (or the spec's) first security requirement to the
// request's Auth tab. OpenAPI 3 keeps schemes in components.securitySchemes,
// Swagger 2 in securityDefinitions.
function authFromSecurity(spec: any, operation: any): any {
  const requirements = operation.security ?? spec.security;
  if (!Array.isArray(requirements) || requirements.length === 0) return undefined;
  const schemes = spec.components?.securitySchemes || spec.securityDefinitions || {};
  const name = Object.keys(requirements[0] || {})[0];
  const scheme = name ? resolveRef(spec, schemes[name]) : undefined;
  if (!scheme) return undefined;
  const type = String(scheme.type || '').toLowerCase();
  const httpScheme = String(scheme.scheme || '').toLowerCase();
  if (type === 'http' && httpScheme === 'bearer') {
    return { type: 'bearer', bearer: { token: '' } };
  }
  if (type === 'basic' || (type === 'http' && httpScheme === 'basic')) {
    return { type: 'basic', basic: { username: '', password: '' } };
  }
  if (type === 'apikey') {
    return { type: 'apikey', apikey: { key: scheme.name || '', value: '', in: scheme.in === 'query' ? 'query' : 'header' } };
  }
  if (type === 'oauth2' || type === 'openidconnect') {
    const flow = scheme.flows ? Object.values<any>(scheme.flows)[0] : scheme;
    return {
      type: 'oauth2',
      oauth2: {
        token: '',
        authUrl: flow?.authorizationUrl || '',
        accessTokenUrl: flow?.tokenUrl || '',
        scope: flow?.scopes ? Object.keys(flow.scopes).join(' ') : '',
      },
    };
  }
  return undefined;
}

// An environment file is a Postman export (`values` + scope marker) or this
// app's own environment export (`variables`, no collection `info`/`item`).
// The app's own export used to be treated as a collection, so it could never
// be imported back.
// Returns a message when the command cannot be parsed (an unclosed quote).
function curlProblem(text: string): string {
  const t = text.trim();
  if (!t) return '';
  let quote = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quote === '"' && c === '\\') i++;
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === '\\') i++;
    else if (c === '"' || c === "'") quote = c;
  }
  return quote ? `Unclosed ${quote === '"' ? 'double' : 'single'} quote.` : '';
}

// The collection / environment name a file will be created with, and the same
// file with a different name (the user can rename before confirming).
function wrapped(p: any) { return !p.info && !p.item && p.collection && typeof p.collection === 'object'; }
function defaultTitle(p: any, format: string): string {
  if (format === 'environment') return p.name || 'Imported environment';
  if (format === 'openapi') return p.info?.title || 'OpenAPI import';
  const c = wrapped(p) ? p.collection : p;
  return c.info?.name || 'Imported collection';
}
function withTitle(p: any, format: string, title: string): any {
  if (format === 'environment') return { ...p, name: title };
  if (format === 'openapi') return { ...p, info: { ...p.info, title } };
  if (wrapped(p)) return { ...p, collection: { ...p.collection, info: { ...p.collection.info, name: title } } };
  return { ...p, info: { ...p.info, name: title } };
}

function isEnvironmentFile(parsed: any): boolean {
  if (parsed._postman_variable_scope === 'environment' || parsed._reqSpace_variable_scope === 'environment') return true;
  if (parsed.info || Array.isArray(parsed.item)) return false;
  return Array.isArray(parsed.values) || Array.isArray(parsed.variables);
}


/** Compiles the imported schema set once (in the validator worker): the reason Validate cannot use it, else null. */
async function wsdlSchemaProblem(schemaId?: string): Promise<string | null> {
  if (!schemaId) return null;
  try {
    const set = await (await import('../../validation')).getValidationSet(schemaId);
    if (!set) return null;
    const r = await (await import('../../validation/xsdWorker')).runXsd({ root: set.root, files: set.files }, 'probe.xml', '<probe/>');
    // EXPLORE-R3-WSDL-5: libxml writes {namespace}local; the local name is what the WSDL's reader knows.
    return r.schemaError ? `The schema of this WSDL could not be compiled, so Validate will not check request payloads: ${r.schemaError.replace(/^[^:]*:\d+: (?:element \w+: )?Schemas parser error : /, '').replace(/\{[^}\s]*\}(?=[A-Za-z_])/g, '')}` : null;
  } catch {
    return null; // the validator is not available here: Validate says so when it is used
  }
}

/** "2 requests in 1 folder"; the folders part is left out when there are none. */
const counts = (requests: number, folders: number) =>
  `${requests} request${requests === 1 ? '' : 's'}${folders ? ` in ${folders} folder${folders === 1 ? '' : 's'}` : ''}`;
const FILE_STATUS = { queued: 'Waiting', busy: 'Importing…', done: 'Imported', error: 'Not imported', part: 'Partly imported' };
/** An OpenAPI import that left a collection with only some of its requests: not to be sent again. */
class PartialImport extends Error {}

export default function ImportModal({ onClose, initialFiles, initialTab, initialCurl }: { onClose: () => void; initialFiles?: File[]; initialTab?: 'wsdl' | 'curl'; initialCurl?: string }) {
  // While files or an OpenAPI definition import, the dialog stays open: closing would hide what is still being created.
  const lockedRef = useRef(false);
  useEscape(() => { if (!lockedRef.current) onClose(); });
  const { activeWorkspace } = useAuthStore();
  const isGuest = useIsGuest();
  const [activeTab, setActiveTab] = useState<'file' | 'openapi' | 'curl' | 'raw' | 'wsdl'>(initialTab ?? 'file');
  const [curlText, setCurlText] = useState(initialCurl ?? '');
  const [rawText, setRawText] = useState('');
  const [openApiRaw, setOpenApiRaw] = useState('');
  const [wsdlUrl, setWsdlUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [wsdlText, setWsdlText] = useState('');
  const [wsdlName, setWsdlName] = useState('');
  const [wsdlUnreachable, setWsdlUnreachable] = useState(false);
  const [progress, setProgress] = useState<{ i: number; n: number } | null>(null);
  const [openApiStopped, setOpenApiStopped] = useState(false);
  const [wsdlFileName, setWsdlFileName] = useState('');
  // A WSDL picked in the File tab: offered to the WSDL tab.
  const [wsdlPicked, setWsdlPicked] = useState<{ name: string; text: string } | null>(null);
  // Files the user added for imports an uploaded / pasted WSDL could not resolve (matched by file name).
  const [wsdlExtras, setWsdlExtras] = useState<{ name: string; content: string }[]>([]);
  // Imports a URL import could not fetch; the user can add each as a file (matched by file name).
  const [wsdlFailed, setWsdlFailed] = useState<{ location: string; reason: string }[]>([]);
  // A pasted / uploaded WSDL's absolute imports are fetched only once the user allows it (they name arbitrary hosts).
  const [wsdlAllowRemote, setWsdlAllowRemote] = useState(false);
  // Absolute imports found while collecting (a URL import, or files fetched after the user allowed their hosts).
  const [wsdlRemoteFound, setWsdlRemoteFound] = useState<string[]>([]);
  const [wsdlResult, setWsdlResult] = useState<null | {
    collectionId: string; name: string; requestCount: number; folderCount: number;
    ports: { name: string; soapVersion: string }[]; warnings: { code: string; message: string }[];
  }>(null);
  type ImportFormat = 'reqSpace' | 'openapi' | 'environment';
  // Every file picked or dropped, imported one after the other. `status` is set once an import of it starts.
  type QueuedFile = { name: string; title: string; parsed: any; format: ImportFormat; status?: keyof typeof FILE_STATUS; message?: string };
  const [fileQueue, setFileQueue] = useState<QueuedFile[]>([]);
  const patchFile = (file: QueuedFile, patch: Partial<QueuedFile>) => setFileQueue((q) => q.map((x) => (x.parsed === file.parsed ? { ...x, ...patch } : x)));
  const filesDone = fileQueue.filter((f) => f.status === 'done' || f.status === 'part').length;
  const filesLeft = fileQueue.length - filesDone;
  const tried = fileQueue.some((f) => f.status);
  const fileParsed = fileQueue[0]?.parsed ?? null;
  const fileName = fileQueue.length > 1 ? `${fileQueue.length} files` : (fileQueue[0]?.name ?? '');
  const importFormat: ImportFormat = fileQueue[0]?.format ?? 'reqSpace';

  // Files dropped anywhere on the app are handed over by the sidebar.
  useEffect(() => { if (initialFiles?.length) void loadFiles(initialFiles); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => loadFiles(Array.from(e.target.files ?? []));

  const loadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const queue: { name: string; title: string; parsed: any; format: ImportFormat }[] = [];
    const failed: string[] = [];
    let wsdl: { name: string; text: string } | null = null;
    for (const file of files) {
      try {
        const text = await file.text();
        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = yaml.load(text);
        }
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        const format: ImportFormat = (parsed.openapi || parsed.swagger) ? 'openapi' : isEnvironmentFile(parsed) ? 'environment' : 'reqSpace';
        queue.push({ name: file.name, title: defaultTitle(parsed, format), parsed, format });
      } catch {
        const xml = decodeXmlBytes(await file.arrayBuffer());
        if (/^\s*<[\s\S]*?<([\w.-]+:)?definitions[\s/>]/.test(xml)) wsdl = { name: file.name, text: xml };
        else failed.push(file.name);
      }
    }
    setFileQueue(queue);
    setWsdlPicked(wsdl);
    if (wsdl) setError(`“${wsdl.name}” is a WSDL file. Import it in the WSDL (SOAP) tab.${failed.length ? ` Could not parse: ${failed.join(', ')}` : ''}`);
    else if (failed.length === 0) setError('');
    else if (files.length === 1) setError('Invalid file format. Please upload a valid JSON or YAML file.');
    else setError(`Could not parse: ${failed.join(', ')}`);
  };

  const handleWsdlFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) loadWsdlDocument(file.name, decodeXmlBytes(await file.arrayBuffer()));
  };

  const loadWsdlDocument = (name: string, text: string) => {
    setWsdlText(text);
    setWsdlFileName(name);
    setWsdlUrl('');
    setWsdlFailed([]);
    setWsdlExtras([]);
    setWsdlAllowRemote(false);
    setWsdlRemoteFound([]);
    setError('');
  };

  const handleWsdlExtras = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    const all = await Promise.all(picked.map(async (f) => ({ name: f.name, content: decodeXmlBytes(await f.arrayBuffer()) })));
    const bad = all.map((r) => { const p = slotProblem(r.name, r.content); return p ? `${r.name}: ${p}` : ''; }).filter(Boolean);
    if (bad.length) setError(bad.join(' '));
    const read = all.filter((r) => !slotProblem(r.name, r.content));
    setWsdlExtras((prev) => [...prev.filter((p) => !read.some((r) => r.name === p.name)), ...read]);
  };

  // WCF-PICK-FILE: "Choose file…" on a missing import adds the chosen file under the name that import matches.
  const pickFor = useRef('');
  const handleWsdlPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !pickFor.current) return;
    const read = { name: nameForImport(pickFor.current), content: decodeXmlBytes(await f.arrayBuffer()) };
    const bad = slotProblem(read.name, read.content);
    if (bad) { setError(`${f.name}: ${bad}`); return; }
    setWsdlExtras((prev) => [...prev.filter((p) => p.name !== read.name), read]);
  };
  const missingBadge = (loc: string) => (
    <span className="shrink-0 inline-flex items-center gap-1.5">
      <span className="px-1.5 py-0.5 rounded bg-warning-subtle border border-warning/40 text-warning">Missing</span>
      <button type="button" data-testid="import-wsdl-pick-file" aria-label={`Choose the file for ${loc}`}
        onClick={() => { pickFor.current = loc; document.getElementById('import-wsdl-pick-file')?.click(); }}
        className="px-1.5 py-0.5 rounded border border-border bg-surface text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">Choose file…</button>
    </span>
  );

  // Relative imports of an uploaded / pasted WSDL cannot be fetched; the user adds those files. A URL import fetches them itself.
  const wsdlPlan = useMemo(
    () => (wsdlText.trim() ? planWsdlBundle({ content: wsdlText }, wsdlExtras) : null),
    [wsdlText, wsdlExtras],
  );
  // Every absolute import waiting for the user's OK: one checkbox allows all of their hosts.
  // Files that could not be loaded: all of them for a URL import; for a document, those on other hosts (the panel
  // below already lists its relative imports).
  const wsdlRemote = useMemo(
    () => Array.from(new Set([...(wsdlText.trim() ? wsdlPlan?.remote ?? [] : []), ...wsdlRemoteFound])),
    [wsdlText, wsdlPlan, wsdlRemoteFound],
  );
  // R5-WSDL-IMPORT-ERRORS: a file already listed with the other-host imports is not listed a second time.
  const wsdlFailedShown = (wsdlText.trim() ? wsdlFailed.filter((f) => /^https?:\/\//i.test(f.location)) : wsdlFailed).filter((f) => !wsdlRemote.includes(f.location));

  // Every import on another host still waits for the user's OK: Import cannot go on, and says so next to the button.
  const wsdlOtherHosts = (n: number) => `This WSDL imports ${n === 1 ? 'a file' : `${n} files`} from other hosts. Check “Fetch them from this machine” to load ${n === 1 ? 'it' : 'them'} from your machine, or add ${n === 1 ? 'it as a file' : 'them as files'}.`;
  // An added file of the same name stands for an import on another host (EXPLORE-R3-WSDL-3): that one needs no fetch.
  const wsdlRemoteAdded = useMemo(() => matchRemoteExtras(wsdlRemote, wsdlExtras), [wsdlRemote, wsdlExtras]);
  const wsdlFailedAdded = useMemo(() => matchRemoteExtras(wsdlFailedShown.map((f) => f.location), wsdlExtras), [wsdlFailedShown, wsdlExtras]);
  const wsdlRemotePending = wsdlRemote.filter((u) => !wsdlRemoteAdded.has(u)).length;
  const wsdlBlocked = activeTab === 'wsdl' && !wsdlResult && wsdlRemotePending > 0 && !wsdlAllowRemote ? wsdlOtherHosts(wsdlRemotePending) : '';
  const addFilesButton = (
    <button type="button" data-testid="import-wsdl-add-files-btn" onClick={() => document.getElementById('import-wsdl-add-files')?.click()}
      className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-border bg-surface text-text hover:bg-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
      <FilePlus className="w-3.5 h-3.5" aria-hidden="true" />Add files…
    </button>
  );

  // Environments imported in this run whose name was already taken here: original name -> the name they got.
  const envRenames = useRef(new Map<string, string>());

  const importReqSpaceCollection = async (json: any) => {
    if (!activeWorkspace) return;
    const { loadWorkspace } = useCollectionStore.getState();
    const res = await api.post('/collections/import', { workspaceId: activeWorkspace._id, collection: renameAttached(json, envRenames.current) });
    await loadWorkspace(activeWorkspace._id);
    // R6-IMPORT-REVEAL: the new collection opens in the tree and is scrolled to, as "Show in collection" does.
    if (res.data?.collectionId) revealCollection(res.data.collectionId);
    useToastStore.getState().addToast('success', `Imported ${res.data?.requests ?? 0} request(s)${res.data?.folders ? ` in ${res.data.folders} folder(s)` : ''}`);
    // A WSDL document of the file that could not be imported (its requests lose the link).
    if (res.data?.warnings?.length) useToastStore.getState().addToast('warning', res.data.warnings.join('\n'));
  };

  const importReqSpaceEnvironment = async (json: any) => {
    if (!activeWorkspace) return;
    // File variables (or a Globals export): the import with its own dialogs (quota first, upload progress, summary).
    if (hasFileRows(json) || json._reqSpace_variable_scope === 'globals' || json._postman_variable_scope === 'globals') { void startEnvironmentImport(json); return; }
    try {
      const { setEnvironments, environments } = await import('../../store/environmentStore').then(m => m.useEnvironmentStore.getState());
      // Postman files list `values`; this app's own export keeps `variables`
      // in the editor's shape.
      const source: any[] = Array.isArray(json.values) ? json.values : (Array.isArray(json.variables) ? json.variables : []);
      const variables = source.filter((v: any) => v && v.key).map((v: any) => {
        const value = v.currentValue || v.value || v.initialValue || '';
        return {
          key: String(v.key),
          initialValue: String(v.initialValue ?? v.value ?? ''),
          currentValue: String(value),
          isSecret: v.isSecret === true || v.type === 'secret',
          enabled: v.enabled !== false,
        };
      });
      
      const res = await api.post(`/workspaces/${activeWorkspace._id}/environments`, {
        name: json.name || 'Imported environment',
        variables,
        ...fileSettings(json),
      });
      setEnvironments([...environments, res.data]);
      const asked = json.name || 'Imported environment';
      if (res.data.name !== asked) {
        envRenames.current.set(asked, res.data.name);
        useToastStore.getState().addToast('info', `An environment named “${asked}” already exists, so this one is “${res.data.name}”.`);
      }
      useRequestStore.getState().openEnvironmentTab(res.data._id, res.data.name);
    } catch (e) {
      console.error(e);
      throw e;
    }
  };

  const importOpenApiSpec = async (spec: any) => {
    if (!activeWorkspace || !spec) return;
    const { createCollection, loadWorkspace, toggleCollectionOpen } = useCollectionStore.getState();

    const title = spec.info?.title || 'OpenAPI import';
    const collection = await createCollection(activeWorkspace._id, title);
    toggleCollectionOpen(collection._id);

    let baseUrl = '';
    if (spec.servers && spec.servers.length > 0 && spec.servers[0].url) {
      baseUrl = spec.servers[0].url;
    } else if (spec.host) {
      const scheme = spec.schemes?.[0] || 'https';
      const basePath = spec.basePath || '';
      baseUrl = `${scheme}://${spec.host}${basePath}`;
    }

    const foldersMap = new Map<string, string>();
    const total = Object.values<any>(spec.paths || {}).reduce((n, item) => n + (item && typeof item === 'object' ? ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'].filter((m) => item[m]).length : 0), 0);
    let made = 0;
    const paths = spec.paths || {};
    const httpMethods = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];

    try {
    for (const [pathKey, pathItem] of Object.entries<any>(paths)) {
      if (!pathItem || typeof pathItem !== 'object') continue;

      for (const method of httpMethods) {
        const operation = pathItem[method];
        if (!operation) continue;
        setProgress({ i: made + 1, n: total });

        const tag = operation.tags?.[0];
        let folderId: string | null = null;
        if (tag) {
          if (foldersMap.has(tag)) {
            folderId = foldersMap.get(tag)!;
          } else {
            const fRes = await api.post(`/collections/${collection._id}/folders`, {
              name: tag,
            });
            folderId = fRes.data._id;
            foldersMap.set(tag, fRes.data._id);
          }
        }

        const reqName = operation.summary || operation.operationId || `${method.toUpperCase()} ${pathKey}`;
        const fullUrl = `${baseUrl}${pathKey}`;

        const params: any[] = [];
        const headers: any[] = [];
        const allParams = [...(pathItem.parameters || []), ...(operation.parameters || [])]
          .map((p: any) => resolveRef(spec, p))
          .filter((p: any) => p && typeof p === 'object');
        for (const p of allParams) {
          if (p.in === 'query') {
            params.push({
              key: p.name,
              value: p.schema?.default !== undefined ? String(p.schema.default) : (p.example !== undefined ? String(p.example) : ''),
              enabled: p.required ?? false,
              description: p.description || '',
            });
          } else if (p.in === 'header') {
            headers.push({
              key: p.name,
              value: p.schema?.default !== undefined ? String(p.schema.default) : (p.example !== undefined ? String(p.example) : ''),
              enabled: p.required ?? false,
              description: p.description || '',
            });
          }
        }

        const auth = authFromSecurity(spec, operation);

        let body: any = { mode: 'none' };
        const reqBodyJson = resolveRef(spec, operation.requestBody)?.content?.['application/json'];
        if (reqBodyJson?.schema) {
          const sample = generateSampleFromSchema(reqBodyJson.schema, spec);
          body = {
            mode: 'raw',
            raw: JSON.stringify(sample, null, 2),
            rawLanguage: 'json',
          };
          headers.push({ key: 'Content-Type', value: 'application/json', enabled: true });
        } else {
          const bodyParam = allParams.find(p => p.in === 'body');
          if (bodyParam?.schema) {
            const sample = generateSampleFromSchema(bodyParam.schema, spec);
            body = {
              mode: 'raw',
              raw: JSON.stringify(sample, null, 2),
              rawLanguage: 'json',
            };
            headers.push({ key: 'Content-Type', value: 'application/json', enabled: true });
          }
        }

        await api.post(`/collections/${collection._id}/requests`, {
          name: reqName,
          method: method.toUpperCase(),
          url: fullUrl,
          params,
          headers,
          body,
          folderId,
          ...(auth ? { auth } : {}),
        });
        made++;
      }
    }
    } catch (err) {
      console.error(err);
      await loadWorkspace(activeWorkspace._id);
      revealCollection(collection._id);
      throw new PartialImport(`Stopped after ${made} of ${total} requests. “${title}” was created with what was imported.`);
    } finally {
      setProgress(null);
    }

    await loadWorkspace(activeWorkspace._id);
    revealCollection(collection._id);
    useToastStore.getState().addToast('success', `Imported “${title}”: ${counts(total, foldersMap.size)}`);
  };

  const curlError = activeTab === 'curl' ? curlProblem(curlText) : '';

  const handleImport = async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    lockedRef.current = activeTab === 'file' || activeTab === 'openapi';
    setError('');
    setWsdlUnreachable(false);
    try {
      if (activeTab === 'file') {
        if (fileQueue.length === 0) { setError('Please select a file first.'); setLoading(false); return; }
        // A retry keeps the renames of the environments already imported.
        if (!tried) envRenames.current.clear();
        const todo = fileQueue.filter((f) => f.status !== 'done' && f.status !== 'part');
        todo.forEach((f) => patchFile(f, { status: 'queued', message: undefined }));
        let failed = 0;
        // Environments first, so a collection in the same run attaches the ones just imported. A failure does not stop the rest.
        for (const f of [...todo].sort((a, b) => Number(b.format === 'environment') - Number(a.format === 'environment'))) {
          patchFile(f, { status: 'busy' });
          try {
            // Untouched names are left out so an invalid file still gets the server's own error.
            const doc = f.title.trim() === defaultTitle(f.parsed, f.format) ? f.parsed : withTitle(f.parsed, f.format, f.title.trim());
            if (f.format === 'openapi') await importOpenApiSpec(doc);
            else if (f.format === 'environment') await importReqSpaceEnvironment(doc);
            else await importReqSpaceCollection(doc);
            patchFile(f, { status: 'done' });
          } catch (err: any) {
            // A file the server refuses is the user's to fix, not a fault to report.
            if (!(err?.response?.status < 500)) console.error(err);
            failed++;
            const message: string = err?.response?.data?.message || err?.message || 'Import failed';
            patchFile(f, { status: err instanceof PartialImport ? 'part' : 'error', message });
            // One plain failure reads as before, in the box above the form.
            if (fileQueue.length === 1 && !(err instanceof PartialImport)) throw err;
            if (err instanceof PartialImport) useToastStore.getState().addToast('error', message);
          }
        }
        if (failed) return;
      } else if (activeTab === 'openapi') {
        if (!openApiRaw.trim()) { setError('Please enter OpenAPI / Swagger definition.'); setLoading(false); return; }
        let parsed: any;
        try {
          parsed = JSON.parse(openApiRaw);
        } catch {
          parsed = yaml.load(openApiRaw);
        }
        if (!parsed || (!parsed.openapi && !parsed.swagger && !parsed.paths)) {
          setError('Invalid OpenAPI or Swagger specification. Missing paths or version.');
          setLoading(false);
          return;
        }
        await importOpenApiSpec(parsed);
      } else if (activeTab === 'curl') {
        // shortcut: only rejects clearly invalid input (no leading "curl" or no URL-like token); the server parser stays lenient.
        if (!/^curl\s/i.test(curlText.trim()) || !/https?:\/\/|localhost|\w\.\w/i.test(curlText)) {
          setError('Not a valid cURL command. It must start with “curl” and include a URL.');
          setLoading(false);
          return;
        }
        const res = await api.post(`/requests/import/curl`, { workspaceId: activeWorkspace._id, curl: curlText });
        useRequestStore.getState().setActiveRequest({
          ...res.data,
          _id: res.data._id || Date.now().toString(),
        }, { unsaved: true, createdNote: 'Imported cURL - not opened (tab limit). Close a tab and import it again.' });
      } else if (activeTab === 'raw') {
        const res = await api.post(`/requests/import/raw-http`, { workspaceId: activeWorkspace._id, raw: rawText });
        useRequestStore.getState().setActiveRequest({
          ...res.data,
          _id: res.data._id || Date.now().toString(),
        }, { unsaved: true, createdNote: 'Imported request - not opened (tab limit). Close a tab and import it again.' });
      } else if (activeTab === 'wsdl') {
        if (!wsdlUrl.trim() && !wsdlText.trim()) { setError('Please enter a WSDL URL or provide a WSDL document.'); setLoading(false); return; }
        // Everything is fetched from the user's own machine (not the server) so internal hosts work and the server is not a request relay.
        const useText = !!wsdlText.trim();
        if (wsdlBlocked) { setLoading(false); return; } // the reason is next to the button
        const allowHosts = wsdlAllowRemote ? wsdlRemote.map((u) => { try { return new URL(u).host; } catch { return ''; } }) : [];
        const { files, failed, remote } = await collectWsdlBundle(useText
          ? { text: wsdlText, name: wsdlFileName || 'service.wsdl', extras: wsdlExtras, allowHosts }
          : { url: wsdlUrl.trim(), extras: wsdlExtras, allowHosts });
        setWsdlFailed(failed);
        const failedMsg = failed.length ? `${failed.map((f) => f.reason).join('; ')}. Add ${failed.length === 1 ? 'that file' : 'those files'} below, or check the URL.` : '';
        if (remote.length) {
          // hosts the user has not seen yet (a URL import's other hosts, or reached through a fetched file): ask again
          setWsdlRemoteFound((prev) => Array.from(new Set([...prev, ...remote])));
          setWsdlAllowRemote(false);
          // the other-hosts reason shows next to the button, not here again
          if (failedMsg) throw new Error(failedMsg);
          setLoading(false);
          return;
        }
        if (failedMsg) throw new Error(failedMsg);
        // EXPLORE-R3-WSDL-6: an API answering JSON is not "not well-formed XML": say what the URL returned.
        if (!useText && /^\s*[[{]/.test(files[0]?.content ?? '')) {
          let json = false;
          try { JSON.parse(files[0].content); json = true; } catch { /* not JSON: the server names the XML problem */ }
          if (json) throw new Error(`${wsdlUrl.trim()} returned JSON, not XML. Use the address of the WSDL document (often the service address with ?wsdl).`);
        }
        const before = useCollectionStore.getState().collections.map((c) => c.name);
        const res = await api.post(`/import/wsdl`, {
          workspaceId: activeWorkspace._id,
          main: 'f0',
          files,
          ...(!useText ? { sourceUrl: wsdlUrl.trim() } : {}),
          ...(wsdlName.trim() ? { name: wsdlName.trim() } : {}),
        });
        const { loadWorkspace } = useCollectionStore.getState();
        await loadWorkspace(activeWorkspace._id);
        const d = res.data ?? {};
        // Like every other import: the new collection opens in the tree, is scrolled to and takes new items.
        if (d.collectionId) revealCollection(d.collectionId);
        const unusable = await wsdlSchemaProblem(d.schemaId);
        const dup = sameNameNote(d.name, before);
        const warnings = [...(dup ? [{ code: 'same-name', message: dup }] : []), ...(d.warnings ?? []), ...(unusable ? [{ code: 'schema-unusable', message: unusable }] : [])];
        if (warnings.length) {
          setWsdlResult({ collectionId: d.collectionId, name: d.name, requestCount: d.requestCount ?? 0, folderCount: d.folderCount ?? 0, ports: d.ports ?? [], warnings });
          setLoading(false);
          return;
        }
        useToastStore.getState().addToast('success', `Imported “${d.name}”: ${counts(d.requestCount ?? 0, d.folderCount ?? 0)}`);
      }
      onClose();
    } catch (err: any) {
      let message: string = err.response?.data?.message || err.message || 'Import failed';
      // EXPLORE-R3-WSDL-6: pasted text is sent as service.wsdl; the user never named it so.
      if (activeTab === 'wsdl' && !wsdlFileName && wsdlText.trim()) message = message.replace(/^service\.wsdl\b/, 'The pasted text').replace(/\bservice\.wsdl\b/g, 'the pasted text');
      if (activeTab === 'wsdl' && !wsdlText.trim() && /could not reach/.test(message)) {
        // In the browser the block is often CORS; the extension and the desktop app send from the machine itself.
        const { getTransport, BrowserTransport } = await import('../../transport');
        const inBrowser = getTransport() instanceof BrowserTransport;
        message += inBrowser ? ' Upload or paste the WSDL document instead, or use the reqSpace extension or the desktop app.' : ' Upload or paste the WSDL document instead.';
        setWsdlUnreachable(inBrowser);
      }
      if (err instanceof PartialImport && activeTab === 'openapi') setOpenApiStopped(true);
      setError(message);
    } finally {
      lockedRef.current = false;
      setLoading(false);
    }
  };

  const locked = loading && (activeTab === 'file' || activeTab === 'openapi');
  const inputClass = 'p-3 border border-border rounded bg-background text-text placeholder:text-text-muted font-mono text-xs focus:border-focus focus-visible:ring-2 focus-visible:ring-focus outline-none';
  const labelClass = 'text-xs font-medium text-text mb-1.5';
  // Icons show the input type: upload, pasted spec, shell command, HTTP text, SOAP document.
  const tabs = [
    { id: 'file', label: 'File', Icon: FileUp },
    { id: 'openapi', label: 'OpenAPI', Icon: Braces },
    { id: 'curl', label: 'cURL', Icon: Terminal },
    { id: 'raw', label: 'Raw HTTP', Icon: FileText },
    { id: 'wsdl', label: 'WSDL (SOAP)', Icon: FileCode },
  ] as const;

  return (
    <ModalOverlay>
      <div role="dialog" aria-modal="true" aria-label="Import" className="bg-background text-text rounded-lg shadow-2xl w-[640px] max-w-full min-h-[min(480px,90vh)] max-h-[90vh] flex flex-col border border-border">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <h2 className="text-base font-semibold">Import</h2>
          <button data-testid="import-close" aria-label="Close" onClick={onClose} disabled={locked} className="disabled:opacity-50 p-1 pointer-coarse:p-2 hover:bg-surface rounded text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-focus outline-none">
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Tab Navigation */}
        <Tabs ariaLabel="Import source" value={activeTab} onChange={(id) => { if (locked) return; setActiveTab(id as typeof activeTab); setError(''); setWsdlPicked(null); setWsdlUnreachable(false); setOpenApiStopped(false); }} className="px-3 sm:px-5"
          items={tabs.map(({ id, label, Icon }) => ({ id, label, icon: <Icon size={14} aria-hidden="true" />, testId: `import-tab-${id}` }))} />

        {/* Tab Content */}
        <div className="flex-1 p-5 flex flex-col min-h-0 overflow-y-auto">
          {error && (
            <div data-testid="import-error" role="alert" className="bg-danger-subtle border border-danger/40 text-danger p-2.5 rounded text-xs mb-3">
              {error}
              {wsdlPicked && activeTab === 'file' && <div className="mt-2"><Button data-testid="import-open-wsdl" variant="secondary" size="sm" onClick={() => { loadWsdlDocument(wsdlPicked.name, wsdlPicked.text); setWsdlPicked(null); setActiveTab('wsdl'); }}>Open in WSDL (SOAP) tab</Button></div>}
              {wsdlUnreachable && <div className="mt-2"><Button data-testid="import-get-app" variant="secondary" size="sm" onClick={() => useExtensionStore.getState().setShowDownloadModal(true)}>Get app</Button></div>}
            </div>
          )}

          {activeTab === 'file' && (
            <div className="flex-1 flex flex-col">
              <label className="flex-1 min-h-40 flex flex-col items-center justify-center border-2 border-dashed border-border hover:border-primary/60 focus-within:border-focus rounded-lg p-8 text-center bg-surface hover:bg-surface/70 transition-colors cursor-pointer relative">
                <input
                  data-testid="import-file-input"
                  type="file"
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  onChange={handleFileUpload}
                  multiple
                  accept=".json,.yaml,.yml"
                />
                <UploadCloud className="w-10 h-10 text-text-muted mb-2.5" aria-hidden="true" />
                {fileParsed ? (
                  <>
                    <div className="font-medium text-success text-sm mb-1 break-all">✓ <bdi>{fileName}</bdi></div>
                    <div className="text-xs text-text-muted">
                      Format: <span data-testid="import-detected-format" className="text-primary-strong dark:text-primary font-semibold">{importFormat === 'openapi' ? 'OpenAPI / Swagger' : fileParsed?._postman_variable_scope === 'globals' ? 'Postman globals' : importFormat === 'environment' ? (fileParsed?._reqSpace_variable_scope ? 'reqSpace environment' : 'Postman environment') : 'Postman / reqSpace collection'}</span>
                      {fileQueue.length > 1 ? ` (+${fileQueue.length - 1} more)` : ''}
                    </div>
                    <div className="text-xs text-text-muted mt-1">Click to choose different files</div>
                  </>
                ) : (
                  <>
                    <div className="text-sm font-medium mb-1">
                      Drag & drop or click to choose a Postman or reqSpace collection, an environment or an OpenAPI / Swagger file
                    </div>
                    <div className="text-xs text-text-muted">Supports .json, .yaml, .yml</div>
                  </>
                )}
              </label>
              {fileQueue.length > 0 && (
                <div className="mt-3 flex flex-col gap-2 max-h-40 overflow-y-auto" data-testid="import-names">
                  {fileQueue.map((f, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="shrink-0 w-32 max-sm:basis-full text-text-muted">{f.format === 'environment' ? 'Environment name' : 'Collection name'}</span>
                      <input
                        data-testid={`import-name-${i}`}
                        aria-label={`Name for ${f.name}`}
                        dir="auto" value={f.title}
                        maxLength={255}
                        onChange={(e) => setFileQueue(q => q.map((x, j) => j === i ? { ...x, title: e.target.value } : x))}
                        disabled={f.status === 'done' || f.status === 'part' || locked}
                        className={`flex-1 min-w-0 ${inputClass} p-2 disabled:opacity-60`}
                      />
                      {fileQueue.length > 1 && !f.status && (
                        <button type="button" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => setFileQueue((q) => q.filter((_, j) => j !== i))}
                          className="shrink-0 p-1 pointer-coarse:p-2 rounded text-text-muted hover:text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">
                          <X size={14} aria-hidden="true" />
                        </button>
                      )}
                      {f.status && <span role="status" data-testid={`import-status-${i}`} className={`shrink-0 ${f.status === 'done' ? 'text-success' : f.status === 'error' || f.status === 'part' ? 'text-danger' : 'text-text-muted'}`}>{FILE_STATUS[f.status]}</span>}
                      {f.message && (fileQueue.length > 1 || f.status === 'part') && <p role="alert" data-testid={`import-file-error-${i}`} className="basis-full text-danger break-words">{f.message}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'openapi' && (
            <div className="flex-1 flex flex-col">
              <label htmlFor="import-openapi-input" className={labelClass}>
                Paste OpenAPI 3.0 or Swagger 2.0 definition (JSON or YAML)
              </label>
              <textarea
                id="import-openapi-input"
                data-testid="import-openapi-input"
                spellCheck={false}
                className={`flex-1 resize-none ${inputClass}`}
                value={openApiRaw}
                readOnly={locked}
                onChange={(e) => { setOpenApiRaw(e.target.value); setOpenApiStopped(false); }}
                placeholder={'openapi: "3.0.0"\ninfo:\n  title: Sample API\n  version: 1.0.0\npaths:\n  /users:\n    get:\n      summary: List users'}
              />
            </div>
          )}

          {locked && progress && <p role="status" data-testid="import-progress" className="mt-2 text-xs text-text">Importing… {progress.i} of {progress.n}</p>}
          {activeTab === 'file' && tried && !loading && filesLeft > 0 && fileQueue.length > 1 && (
            <p role="status" data-testid="import-summary" className="mt-2 text-xs text-text">{filesDone} of {fileQueue.length} files imported.{filesDone ? ' Files already imported are not imported again.' : ''}</p>
          )}

          {activeTab === 'curl' && (
            <div className="flex-1 flex flex-col">
              <label htmlFor="import-curl-input" className={labelClass}>Paste cURL command</label>
              <textarea
                id="import-curl-input"
                data-testid="import-curl-input"
                spellCheck={false}
                className={`flex-1 resize-none ${inputClass}`}
                value={curlText}
                onChange={(e) => setCurlText(e.target.value)}
                placeholder='curl -X GET "https://api.example.com/users" -H "Authorization: Bearer token"'
              />
              {curlError && <p data-testid="import-curl-error" className="text-xs text-danger mt-1.5">{curlError}</p>}
            </div>
          )}
          {activeTab === 'raw' && (
            <div className="flex-1 flex flex-col">
              <label htmlFor="import-raw-input" className={labelClass}>Paste raw HTTP request</label>
              <textarea
                id="import-raw-input"
                data-testid="import-raw-input"
                spellCheck={false}
                className={`flex-1 resize-none ${inputClass}`}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={`POST /api/users HTTP/1.1\nHost: example.com\nContent-Type: application/json\n\n{\n  "name": "Test"\n}`}
              />
            </div>
          )}
          {activeTab === 'wsdl' && wsdlResult && (
            <div className="flex-1 flex flex-col gap-3">
              <div data-testid="import-wsdl-result" className="flex items-start gap-2.5">
                <CircleCheck className="w-5 h-5 text-success shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold break-words">Imported “<bdi>{wsdlResult.name}</bdi>”</h3>
                  <div className="text-xs text-text-muted mt-0.5">
                    {wsdlResult.requestCount} request{wsdlResult.requestCount === 1 ? '' : 's'} in {wsdlResult.folderCount} folder{wsdlResult.folderCount === 1 ? '' : 's'}
                    {wsdlResult.ports.length > 0 && <> · {wsdlResult.ports.map((p) => `${p.name} (SOAP ${p.soapVersion})`).join(', ')}</>}
                  </div>
                </div>
              </div>
              <div data-testid="import-wsdl-warnings" className="bg-warning-subtle border border-warning/40 rounded p-3 text-xs">
                <h4 className="flex items-center gap-1.5 font-semibold text-text mb-2">
                  <TriangleAlert className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
                  {wsdlResult.warnings.length} note{wsdlResult.warnings.length === 1 ? '' : 's'}
                </h4>
                <ul className="space-y-1.5">
                  {wsdlResult.warnings.map((w, i) => (
                    <li key={i} className="flex items-start gap-2">
                      {w.code === 'encoded-binding'
                        ? <TriangleAlert className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" aria-hidden="true" />
                        : <Info className="w-3.5 h-3.5 text-info shrink-0 mt-0.5" aria-hidden="true" />}
                      <span data-testid="import-wsdl-warning" className="min-w-0 break-words">{w.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {activeTab === 'wsdl' && isGuest && <LockPanel feature="wsdl" />}
          {activeTab === 'wsdl' && !isGuest && !wsdlResult && (
            <div className="flex-1 flex flex-col">
              <label htmlFor="import-wsdl-input" className={labelClass}>WSDL URL</label>
              <input
                id="import-wsdl-input"
                data-testid="import-wsdl-input"
                type="url"
                spellCheck={false}
                className={`w-full ${inputClass}`}
                value={wsdlUrl}
                onChange={(e) => {
                  // One source at a time (EXPLORE-R2-WSDL): a typed URL replaces a chosen or pasted document.
                  if (e.target.value && (wsdlText || wsdlFileName)) { setWsdlText(''); setWsdlFileName(''); setWsdlExtras([]); }
                  setWsdlUrl(e.target.value); setWsdlFailed([]); setWsdlRemoteFound([]); setWsdlAllowRemote(false);
                }}
                placeholder='http://www.dneonline.com/calculator.asmx?wsdl'
              />
              {wsdlFailedShown.length > 0 && (
                <div data-testid="import-wsdl-failed" className="mt-3 bg-warning-subtle border border-warning/40 rounded p-3 text-xs">
                  <h4 className="flex items-center gap-1.5 font-semibold text-text">
                    <TriangleAlert className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
                    {wsdlFailedShown.length === 1 ? '1 imported file could not be loaded' : `${wsdlFailedShown.length} imported files could not be loaded`}
                  </h4>
                  <p className="text-text-muted mt-1">Add each one as a file (matched by file name), then import again.</p>
                  <ul className="mt-2 space-y-1">
                    {wsdlFailedShown.map((f) => {
                      const added = wsdlFailedAdded.has(f.location);
                      return (
                        <li key={f.location} data-testid="import-wsdl-missing-item" className="flex items-center justify-between gap-2">
                          <span className="font-mono truncate" title={f.reason}>{f.location}</span>
                          {added
                            ? <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-success-subtle text-success"><CircleCheck className="w-3 h-3" aria-hidden="true" />Added</span>
                            : missingBadge(f.location)}
                        </li>
                      );
                    })}
                  </ul>
                  <div className="mt-2 flex items-center gap-2">{addFilesButton}</div>
                </div>
              )}
              <label htmlFor="import-wsdl-name" className={`${labelClass} mt-3`}>Collection name (optional)</label>
              <input id="import-wsdl-name" data-testid="import-wsdl-name" maxLength={255} className={`w-full ${inputClass}`} value={wsdlName} onChange={(e) => setWsdlName(e.target.value)} placeholder="From the WSDL" />
              <label htmlFor="import-wsdl-file" className={`${labelClass} mt-3`}>Or upload / paste a WSDL document</label>
              <FilePicker id="import-wsdl-file" testId="import-wsdl-file" accept=".wsdl,.xml" label="WSDL file" onChange={handleWsdlFile} fileName={wsdlFileName} />
              <textarea
                aria-label="WSDL document"
                data-testid="import-wsdl-text"
                spellCheck={false}
                className={`h-24 resize-none ${inputClass}`}
                // A chosen file is shown by its name only: this box holds pasted text (EXPLORE-R3-WSDL-1, one source at a time).
                value={wsdlFileName ? '' : wsdlText}
                onChange={(e) => {
                  if (wsdlFileName) { setWsdlFileName(''); setWsdlExtras([]); setWsdlFailed([]); setWsdlAllowRemote(false); }
                  setWsdlText(e.target.value); setWsdlRemoteFound([]); if (e.target.value) setWsdlUrl('');
                }}
                placeholder="<definitions ...>"
              />
              {wsdlRemote.length > 0 && (
                <div data-testid="import-wsdl-remote" className="mt-3 bg-warning-subtle border border-warning/40 rounded p-3 text-xs">
                  <h4 className="flex items-center gap-1.5 font-semibold text-text">
                    <TriangleAlert className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
                    This WSDL imports {wsdlRemote.length === 1 ? 'a file' : `${wsdlRemote.length} files`} from other hosts
                  </h4>
                  <p className="text-text-muted mt-1">Fetch them from this machine, or add each one as a file (matched by the file name shown; * stands for any start, e.g. Service.svc.xsd2.xsd).</p>
                  <ul className="mt-2 space-y-1">
                    {wsdlRemote.map((u) => (
                      <li key={u} data-testid="import-wsdl-remote-item" className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate" title={u}>
                          <span className="font-mono">{u}</span>{isLocalAddress(u) && <span className="ml-1.5 text-warning">(local or private network address)</span>}
                          <span className="block text-text-muted">file name: <span className="font-mono">{remoteFileName(u) || '—'}</span></span>
                          {wsdlFailed.find((f) => f.location === u) && !wsdlRemoteAdded.has(u) && <span data-testid="import-wsdl-remote-reason" className="block text-warning">{wsdlFailed.find((f) => f.location === u)!.reason.replace(/^Could not load \S+ /, '').replace(/^\((.*)\)$/, '$1')}; add the file here</span>}
                        </span>
                        {wsdlRemoteAdded.has(u)
                          ? <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-success-subtle text-success"><CircleCheck className="w-3 h-3" aria-hidden="true" />Added</span>
                          : missingBadge(u)}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <label className="flex items-center gap-2 text-text">
                      <input type="checkbox" data-testid="import-wsdl-allow-remote" checked={wsdlAllowRemote} onChange={(e) => setWsdlAllowRemote(e.target.checked)} />
                      Fetch them from this machine
                    </label>
                    {addFilesButton}
                  </div>
                </div>
              )}
              {wsdlPlan && (wsdlPlan.rows.length > 0 || wsdlPlan.unused.length > 0) && (
                <div data-testid="import-wsdl-missing" className="mt-3 bg-warning-subtle border border-warning/40 rounded p-3 text-xs">
                  {(() => {
                    const remaining = wsdlPlan.rows.filter((r) => !r.extra).length;
                    return (
                      <>
                        <h4 className="flex items-center gap-1.5 font-semibold text-text">
                          <TriangleAlert className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
                          {wsdlPlan.rows.length === 0
                            ? 'Added files are not referenced'
                            : remaining
                              ? `${remaining} referenced file${remaining === 1 ? '' : 's'} not found`
                              : 'All referenced files added'}
                        </h4>
                        <p className="text-text-muted mt-1">
                          {remaining
                            ? 'This WSDL imports these by relative path. Add them (matched by file name); the import needs every file it references.'
                            : wsdlPlan.rows.length ? 'Every import is resolved. Ready to import.' : ''}
                        </p>
                        {wsdlPlan.rows.length > 0 && (
                          <ul className="mt-2 space-y-1">
                            {wsdlPlan.rows.map((r) => (
                              <li key={r.location} data-testid="import-wsdl-missing-item" className="flex items-center justify-between gap-2">
                                <span className="font-mono truncate" title={r.location}>{r.location}</span>
                                {r.extra
                                  ? <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-success-subtle text-success"><CircleCheck className="w-3 h-3" aria-hidden="true" />Added</span>
                                  : missingBadge(r.location)}
                              </li>
                            ))}
                          </ul>
                        )}
                        {wsdlPlan.unused.length > 0 && (
                          <p data-testid="import-wsdl-extra" className="text-text-muted mt-2">
                            {wsdlPlan.unused.length === 1 ? '1 added file is' : `${wsdlPlan.unused.length} added files are`} not referenced by any import and will be ignored: <span className="font-mono">{wsdlPlan.unused.join(', ')}</span>
                          </p>
                        )}
                      </>
                    );
                  })()}
                  <div className="mt-2 flex items-center gap-2">{addFilesButton}</div>
                </div>
              )}
              {/* One input for every "Add files…" button above (EXPLORE-R3-WSDL-3: two inputs shared this id). */}
              <input id="import-wsdl-pick-file" data-testid="import-wsdl-pick-file-input" type="file" accept=".wsdl,.xsd,.xml,.svc,.asmx" tabIndex={-1} className="sr-only" aria-label="The file for this import" onChange={handleWsdlPick} />
              <input id="import-wsdl-add-files" data-testid="import-wsdl-add-files" type="file" multiple accept=".wsdl,.xsd,.xml,.svc,.asmx" tabIndex={-1} className="sr-only" aria-label="Add the imported files" onChange={handleWsdlExtras} />
              <p className="text-xs text-text-muted mt-3">
                Creates a collection named after the WSDL, with a folder per port and a request per operation. Imported xsd/wsdl files are fetched and kept for validation.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
          {wsdlBlocked && <p data-testid="import-wsdl-blocked" role="status" className="mr-auto min-w-0 text-xs text-warning">{wsdlBlocked}</p>}
          {activeTab === 'wsdl' && wsdlResult ? (
            <>
              <Button data-testid="import-done" variant="secondary" size="sm" onClick={() => { useToastStore.getState().addToast('success', `Imported “${wsdlResult.name}”: ${counts(wsdlResult.requestCount, wsdlResult.folderCount)}`); onClose(); }}>Done</Button>
              <Button data-testid="import-open-collection" size="sm" onClick={() => { revealCollection(wsdlResult.collectionId); onClose(); }}>Open collection</Button>
            </>
          ) : activeTab === 'openapi' && openApiStopped ? (
            <Button data-testid="import-done" size="sm" onClick={onClose}>Done</Button>
          ) : activeTab === 'file' && tried && !loading && filesLeft === 0 ? (
            <Button data-testid="import-done" size="sm" onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button
                data-testid="import-cancel"
                variant="secondary"
                size="sm"
                onClick={onClose}
                disabled={locked}
              >
                {tried && activeTab === 'file' && !loading ? 'Close' : 'Cancel'}
              </Button>
              <Button
                data-testid="import-submit"
                onClick={handleImport}
                title={wsdlBlocked || undefined}
                disabled={
                  loading || !!wsdlBlocked || !!curlError || (activeTab === 'wsdl' && isGuest) || (activeTab === 'file' && fileQueue.some(f => !f.title.trim())) ||
                  (activeTab === 'file' ? fileQueue.length === 0 : activeTab === 'openapi' ? !openApiRaw.trim() : activeTab === 'curl' ? !curlText.trim() : activeTab === 'raw' ? !rawText.trim() : !wsdlUrl.trim() && !wsdlText.trim())
                }
                size="sm"
              >
                {loading ? 'Importing…' : activeTab === 'file' && tried && fileQueue.length > 1 ? (filesLeft === 1 ? 'Try again' : `Try ${filesLeft} files again`) : 'Import'}
              </Button>
            </>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
