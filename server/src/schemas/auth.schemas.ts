import { z } from 'zod';

export const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name is too long (max 100 characters)')
    .refine((v) => !/[<>]/.test(v), 'Name cannot contain < or > characters'),
  email: z.string().trim().email('Invalid email'),
  password: z.string().min(8, 'Password must be at least 8 characters')
}).strict();

export const requestRegistrationSchema = z.object({
  email: z.string().trim().email('Invalid email'),
}).strict();

export const completeRegistrationSchema = z.object({
  token: z.string().min(1).max(2000),
  name: registerSchema.shape.name,
  password: registerSchema.shape.password,
}).strict();

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Invalid email'),
}).strict();

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(2000),
  password: registerSchema.shape.password,
}).strict();

// Login accepts a bare username ("admin") as well as an email, so only values
// that contain "@" must be well-formed emails (A1.7); surrounding spaces are
// trimmed (A1.6).
export const loginSchema = z.object({
  email: z.string().trim().refine(
    (v) => !v.includes('@') || z.string().email().safeParse(v).success,
    'Invalid email',
  ),
  password: z.string()
}).strict();

export const setupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name is too long (max 100 characters)')
    .refine((v) => !/[<>]/.test(v), 'Name cannot contain < or > characters'),
  email: z.string().trim().min(1, 'Username or email is required').refine(
    (v) => !v.includes('@') || z.string().email().safeParse(v).success,
    'Invalid email',
  ),
  password: z.string().min(8, 'Password must be at least 8 characters'),
}).strict();

export const updateProfileSchema = z.object({
  name: registerSchema.shape.name,
}).strict();

export const changePasswordSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters')
}).strict();

export const oauthCodeSchema = z.object({
  code: z.string(),
  redirectUri: z.string().url(),
  state: z.string()
}).strict();
export const googleAuthSchema = oauthCodeSchema;

// Known settings are validated; unknown keys pass through and are dropped by the
// route's allowlist. timeout is in ms (0 = none), capped at 1 hour (P2.2).
export const updateSettingsSchema = z.object({
  followRedirects: z.boolean().optional(),
  verifySsl: z.boolean().optional(),
  sendNoCacheHeader: z.boolean().optional(), // unused: still accepted so older clients can save
  encodeUrl: z.boolean().optional(),
  timeout: z.number().int().min(0).max(3600000).optional(),
  proxyEnabled: z.boolean().optional(),
  proxyMode: z.enum(['none', 'system', 'custom']).optional(),
  proxyUrl: z.string().max(2048).optional(),
  proxyScope: z.enum(['all', 'domains']).optional(),
  proxyDomains: z.string().max(2048).optional(),
  noProxy: z.string().max(2048).optional(),
  proxyAuthEnabled: z.boolean().optional(),
  proxyUsername: z.string().max(512).optional(),
  proxyPassword: z.string().max(512).optional(),
  saveHistory: z.boolean().optional(),
  sendCookies: z.boolean().optional(),
  // Validate responses of WSDL-linked requests after every send (a request can override it).
  validateResponses: z.boolean().optional(),
  // Picking a text variable in a JSON body adds quotes around it (default on).
  quoteTextVariables: z.boolean().optional(),
  // Most request tabs open at once; opening one more asks which to close (TABS-LIMIT).
  maxOpenTabs: z.number().int().min(5).max(50).optional(),
  shortcuts: z.record(z.string(), z.string().max(64)).optional(),
  // Sidebar collection order per workspace id.
  collectionSort: z.record(z.string().max(36), z.enum(['manual', 'created', 'updated', 'name'])).optional(),
  // Favorite collection ids per workspace id (the old "pinned" key: pins became favorites).
  pinnedCollections: z.record(z.string().max(36), z.array(z.string().max(36)).max(500)).optional(),
  // Favorite request ids per workspace id.
  favoriteRequests: z.record(z.string().max(36), z.array(z.string().max(36)).max(500)).optional(),
  // Watch panel: the variables watched per workspace id. Names and sources only, never values.
  watchedVariables: z.record(z.string().max(36), z.array(z.object({
    scope: z.enum(['profile', 'environment', 'collection', 'global']), key: z.string().min(1).max(500), collectionId: z.string().max(36).optional(),
  }).strict()).max(200)).optional(),
}).passthrough();

export const addCertificateSchema = z.object({
  hostname: z.string(),
  cert: z.string(),
  key: z.string(),
  passphrase: z.string().optional()
}).strict();

// null or 'never' = a token that does not expire (90 is kept for API clients; the UI offers never/1/7/30)
const tokenDays = z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90), z.null(), z.literal('never')])
  .transform(v => (v === 'never' ? null : v));

export const createAccessTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresInDays: tokenDays,
  currentPassword: z.string().max(200).optional(),
});

/** Omitting expiresInDays keeps the old token's duration. */
export const rotateAccessTokenSchema = z.object({
  expiresInDays: tokenDays.optional(),
  currentPassword: z.string().max(200).optional(),
});
