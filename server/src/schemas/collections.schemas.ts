import { z } from 'zod';
import { wsdlBundleFileSchema } from './importExport.schemas';

export const requestAuthSchema = z.object({
  type: z.enum(['none', 'basic', 'bearer', 'oauth2', 'header', 'apikey', 'ntlm', 'wsse', 'inherit']),
  basic: z.object({ username: z.string(), password: z.string() }).optional(),
  bearer: z.object({ token: z.string(), prefix: z.string().max(50).optional() }).optional(),
  header: z.object({ key: z.string(), value: z.string() }).optional(),
  apikey: z.object({ key: z.string(), value: z.string(), in: z.enum(['header', 'query']) }).optional(),
  ntlm: z.object({ username: z.string().optional(), password: z.string().optional(), domain: z.string().optional(), workstation: z.string().optional() }).optional(),
  oauth2: z.record(z.string(), z.any()).optional(),
  wsse: z.object({ username: z.string().optional(), password: z.string().optional(), passwordType: z.enum(['text', 'digest']).optional(), nonce: z.boolean().optional(), timestamp: z.boolean().optional(), ttl: z.string().max(20).optional() }).optional()
}).strict();

// Descriptions (docs/plans/descriptions-spec.md): an edit from the app or the API may set at most this many characters.
// Imported descriptions are kept whole, and a save that resends an unchanged longer one is not an edit of it.
export const DESCRIPTION_LIMIT = 100_000;
export const DESCRIPTION_TOO_LONG = 'The description is longer than 100,000 characters.';
/** True when `next` would store a description over the limit that differs from the stored one. */
export const descriptionTooLong = (next: unknown, stored?: string | null) =>
  typeof next === 'string' && next.length > DESCRIPTION_LIMIT && next !== (stored ?? '');

export const createCollectionSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  variables: z.any().optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
  // A duplicate: the collection whose "Who can open it" and people list the copy keeps (same workspace only).
  copyAccessFrom: z.string().optional()
}).strict();

export const updateCollectionSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  variables: z.any().optional(),
  auth: requestAuthSchema.optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
  order: z.number().optional(),
  // R5-SETTINGS-LOST-UPDATE: the version the client edited. Sent: a newer version from another user or session is a 409 STALE.
  baseVersion: z.number().int().min(0).optional(),
}).strict();

export const createFolderSchema = z.object({
  name: z.string().trim().min(1),
  parentFolderId: z.string().nullable().optional(),
  description: z.string().optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional()
}).strict();

export const updateFolderSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  collectionId: z.string().optional(),
  parentFolderId: z.string().nullable().optional(),
  auth: requestAuthSchema.optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
  order: z.number().optional(),
  // R5-SETTINGS-LOST-UPDATE: the version the client edited. Sent: a newer version from another user or session is a 409 STALE.
  baseVersion: z.number().int().min(0).optional(),
}).strict();

// Not .strict(): a row can legitimately carry client-side extras — the
// browser File object behind a form-data file row (`file`), or the `_id` that
// WSDL-imported headers were stored with. Rejecting those failed the whole
// save with a 400; stripping them keeps the row and drops the noise.
export const requestItemSchema = z.object({
  key: z.string(),
  value: z.preprocess((v) => (v == null ? '' : typeof v === 'string' ? v : String(v)), z.string()),
  enabled: z.boolean().optional(),
  type: z.string().optional(),
  content: z.string().optional(),
  filename: z.string().optional(),
  description: z.string().optional(),
  // A file row: what was attached; sha256 only when the content is saved with the request.
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  size: z.number().int().min(0).optional(),
  contentType: z.string().max(255).optional(),
  // A file row that takes its file from a file variable, by name (`temp.<name>`: a temporary one of a window).
  var: z.string().min(1).max(255).optional()
});

export const requestBinarySchema = z.object({
  filename: z.string().max(1024).optional(),
  size: z.number().int().min(0).optional(),
  contentType: z.string().max(255).optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  var: z.string().min(1).max(255).optional()
}).strict();

export const requestBodySchema = z.object({
  mode: z.enum(['none', 'raw', 'urlencoded', 'form-data', 'binary', 'graphql']),
  raw: z.string().optional(),
  rawLanguage: z.enum(['json', 'text', 'xml', 'html', 'javascript']).optional(),
  urlencoded: z.array(requestItemSchema).optional(),
  formData: z.array(requestItemSchema).optional(),
  graphql: z.object({ query: z.string(), variables: z.string() }).optional(),
  binary: requestBinarySchema.optional(),
  _isFormData: z.boolean().optional(),
  items: z.array(requestItemSchema).optional()
}).strict();

// Per-request overrides of the global settings, plus the connection settings of a
// saved WS / Socket.IO / SSE connection tab.
export const requestSettingsSchema = z.object({
  followRedirects: z.boolean().optional(),
  verifySsl: z.boolean().optional(),
  timeout: z.number().int().min(0).max(3600000).optional(),
  encodeUrl: z.boolean().optional(),
  connection: z.record(z.string(), z.any()).optional(),
  // Link to an imported WSDL (api_schemas row) and the operation inside it; the Validate action reads this.
  // `generated`: hash of what the import / New SOAP request / Refresh generated (Refresh WSDL detects edits with it).
  schema: z.object({ id: z.string().max(36), operation: z.string().max(512), generated: z.object({ hash: z.string().max(64), at: z.string().max(40) }).strict().optional() }).strict().optional(),
  // Validate the response against the WSDL after every send (unset = the global setting).
  validateResponse: z.boolean().optional(),
  // Values for the `:name` segments of the URL path (Postman's url.variable).
  pathVariables: z.array(z.object({ key: z.string(), value: z.string() }).strict()).max(100).optional(),
  // "Wait for a Kafka message": the saved connection by id (never its sign-in), and what the message must match.
  waitForMessage: z.object({
    on: z.boolean(),
    connectionId: z.string().max(36),
    topic: z.string().max(500),
    any: z.boolean(),
    conditions: z.array(z.object({ in: z.enum(['json', 'key', 'header']), name: z.string().max(500), from: z.enum(['response', 'text']), value: z.string().max(2000) }).strict()).max(5),
    seconds: z.string().max(10)
  }).strict().optional()
}).strict();

const requestFieldsSchema = z.object({
  name: z.string().trim().min(1),
  method: z.string(),
  url: z.string(),
  params: z.array(requestItemSchema).optional(),
  headers: z.array(requestItemSchema).optional(),
  auth: requestAuthSchema.optional(),
  body: requestBodySchema.optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
  description: z.string().optional(),
  settings: requestSettingsSchema.optional(),
  folderId: z.string().nullable().optional(),
  order: z.number().optional()
}).strict();

// copySnapshotsFrom: a request whose saved responses the new one gets too (duplicate, copy to workspace).
export const createRequestSchema = requestFieldsSchema.extend({
  copySnapshotsFrom: z.string().max(36).optional()
}).strict();

export const updateRequestSchema = requestFieldsSchema.partial().extend({
  collectionId: z.string().optional(),
  order: z.number().optional(),
  // CONFLICT-SESSION: the version the client edited. Sent: a newer version from another user or session is a 409 STALE.
  baseVersion: z.number().int().min(0).optional(),
}).strict();

export const addCommentSchema = z.object({
  text: z.string().min(1)
}).strict();

export const reorderSchema = z.object({
  type: z.enum(['collection', 'folder', 'request']),
  items: z.array(z.object({
    id: z.string(),
    order: z.number()
  }).strict())
}).strict();

// New SOAP requests from the operations of a stored WSDL. folderId: a folder of the collection, null (the root) or
// 'auto' (each operation's Service/Port folder, created when missing).
export const createSoapRequestsSchema = z.object({
  operations: z.array(z.string().min(1).max(512)).min(1).max(100),
  folderId: z.string().max(36).nullable().optional(),
  name: z.string().trim().min(1).max(255).optional()
}).strict();

// Refresh WSDL: the source URL of a stored WSDL, a preview (the same bundle body as POST /import/wsdl), an apply.
export const updateApiSchemaSchema = z.object({ sourceUrl: z.string().trim().max(4000).nullable() }).strict();

export const refreshPreviewSchema = z.object({
  wsdl: z.string().min(1).max(5_000_000).optional(),
  sourceUrl: z.string().max(4000).optional(),
  sourceKind: z.enum(['url', 'file', 'paste']).optional(),
  main: z.string().max(64).optional(),
  files: z.array(wsdlBundleFileSchema).min(1).max(50).optional(),
}).strict();

export const refreshApplySchema = z.object({
  previewId: z.string().min(1).max(64),
  baseSha256: z.string().min(1).max(64),
  /** Edited requests of changed operations: overwrite / keep / new; requests of removed operations that hold work: delete. */
  decisions: z.record(z.string().max(36), z.enum(['overwrite', 'keep', 'new', 'delete'])).optional(),
  options: z.object({
    keepValues: z.boolean().optional(), keepHeaders: z.boolean().optional(), createNew: z.boolean().optional(),
    endpoints: z.boolean().optional(), removed: z.enum(['delete', 'mark', 'obsolete']).optional(), backup: z.boolean().optional(),
  }).strict().optional(),
  /** Added operations not to create a request for. */
  skipCreate: z.array(z.string().max(512)).max(2000).optional(),
  /** Save the URL the preview was fetched from as the source URL. */
  saveSourceUrl: z.boolean().optional(),
  /** The reviewed requests and their versions (preview `requests[].updatedAt`): a request changed or added since is 409. */
  requests: z.array(z.object({ id: z.string().max(36), updatedAt: z.string().max(40).nullable() }).strict()).max(5000).optional(),
}).strict();

// A snapshot: the request as written and the response it got (sanitised and capped by the server).
export const createSnapshotSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
  isSample: z.boolean().optional(),
  includeSecrets: z.boolean().optional(),
  request: z.object({
    method: z.string().min(1).max(20),
    url: z.string().max(16384),
    resolvedUrl: z.string().max(16384).optional(),
    params: z.array(requestItemSchema).max(1000).optional(),
    headers: z.array(requestItemSchema).max(1000).optional(),
    auth: requestAuthSchema.optional(),
    body: requestBodySchema.optional()
  }).strict(),
  response: z.object({
    status: z.number().int().min(0).max(999),
    statusText: z.string().max(200),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
    // The client already cuts the body at 512 KB; this only bounds what a hand-made call can send.
    body: z.string().max(2 * 1024 * 1024),
    isBase64: z.boolean().optional(),
    responseTime: z.number().min(0),
    size: z.number().min(0)
  }).strict()
}).strict();

export const updateSnapshotSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional()
}).strict();

// Find and replace / bulk edit (utils/findReplace.ts has the contract).
const findKey = z.string().min(1).max(1000);
export const findReplacePreviewSchema = z.object({
  folderId: z.string().max(36).nullable().optional(),
  target: z.enum(['url', 'query', 'headers', 'auth', 'body', 'preRequestScript', 'testScript', 'all']),
  op: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), find: findKey, replace: z.string().max(10_000), matchCase: z.boolean(), wholeWord: z.boolean(), regex: z.boolean() }).strict(),
    z.object({ kind: z.literal('addOrSet'), key: findKey, value: z.string().max(10_000), mode: z.enum(['orCreate', 'existingOnly']) }).strict(),
    z.object({ kind: z.literal('removeKey'), key: findKey }).strict(),
    z.object({ kind: z.literal('reset'), removeSoapHeaders: z.boolean().optional() }).strict(),
    z.object({
      kind: z.literal('setAuth'),
      auth: requestAuthSchema.extend({ type: z.enum(['inherit', 'none', 'bearer', 'basic', 'apikey']) }).strict(),
      onlyIfType: z.array(z.enum(['hasCredentials', 'inherit', 'none', 'bearer', 'basic', 'apikey', 'oauth2', 'ntlm', 'header'])).max(9).optional(),
    }).strict(),
    z.object({ kind: z.literal('clearScript') }).strict(),
    z.object({ kind: z.literal('addSnippet'), code: z.string().min(1).max(100_000), position: z.enum(['start', 'end', 'replace']) }).strict(),
  ]),
  dirtyRequestIds: z.array(z.string().max(36)).max(1000).optional(),
}).strict();

export const findReplaceApplySchema = z.object({
  previewId: z.string().min(1).max(64),
  include: z.record(z.string().max(36), z.union([z.literal('all'), z.array(z.string().max(100)).max(20_000)])).optional(),
  exclude: z.array(z.string().max(36)).max(5000).optional(),
}).strict();

// Collection access (docs/plans/collection-access-spec.md): one person's grant in the list. "Who can open it" is gone
// (owner decision 2026-12-14): the route still takes `access` so it can refuse 'listed' with a plain message.
const listedRole = z.enum(['viewer', 'editor']);
export const updateCollectionAccessSchema = z.object({
  access: z.string().max(16),
}).strict();

export const updateCollectionPersonSchema = z.object({
  userId: z.string().min(1).max(36).optional(),
  email: z.string().trim().toLowerCase().email().max(255).optional(),
  // null: out of the list (Remove access / Back to workspace role).
  role: listedRole.nullable(),
}).strict().refine((b) => !!b.userId !== !!b.email, { message: 'userId or email required' });

// Environments attached to a collection (collection-environment-spec): the whole ordered list, default first, max 10.
export const MAX_COLLECTION_ENVIRONMENTS = 10;
export const setCollectionEnvironmentsSchema = z.object({
  environmentIds: z.array(z.string().min(1).max(36)).max(MAX_COLLECTION_ENVIRONMENTS, `Up to ${MAX_COLLECTION_ENVIRONMENTS} environments per collection`),
}).strict();
