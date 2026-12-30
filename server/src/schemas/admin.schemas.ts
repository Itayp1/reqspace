import { z } from 'zod';

// Mirrors the shape AdminPage sends (the stored SystemConfig minus its id).
// Nested objects are plain z.object(), which strips unknown keys rather than
// rejecting them — so every field the settings screen edits has to be listed
// here, or the save silently drops it. googleOAuth, smtp, allowedEmailDomains
// and the proxy credentials used to be missing, which meant the admin could
// never store an SMTP server or Google OAuth client from the UI.
// Empty clears the field; otherwise it must be an http(s) URL.
const httpUrl = z.string().refine((v) => v === '' || /^https?:\/\//i.test(v) && URL.canParse(v), 'Must be an http(s) URL').optional();

const oauthProviderSchema = z.object({
  enabled: z.boolean().optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  proxyUrl: httpUrl,
  // Hostname only (optional scheme/port, no path): the server appends /auth/<provider>/callback.
  redirectHost: z.string().refine((v) => {
    if (v === '') return true;
    const full = /^https?:\/\//i.test(v) ? v : `https://${v}`;
    if (!URL.canParse(full)) return false;
    const u = new URL(full);
    return u.pathname === '/' && !u.search && !u.hash && !u.username;
  }, 'Enter only the hostname (e.g. app.example.com), not a full URL path').optional(),
});

const redisFields = z.object({
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(255),
  password: z.string().max(1024),
  tls: z.boolean(),
  db: z.number().int().min(0).max(15),
});

export const updateConfigSchema = z.object({
  auth: z.object({
    disableAdminLogin: z.boolean().optional(),
    guestMode: z.boolean().optional(),
    inviteSignUp: z.boolean().optional(),
    publicUrl: z.string().max(300).refine((v) => {
      if (v === '') return true;
      if (!/^https?:\/\//i.test(v) || !URL.canParse(v)) return false;
      const u = new URL(v);
      return (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username;
    }, 'Enter the address only, like https://reqspace.example.com').optional(),
    userDirectoryGlobal: z.boolean().optional(),
    allowedEmailDomains: z.array(z.string()).optional(),
    jwtTtlDays: z.number().int().min(1).max(365).optional(),
    jwtRefreshHoursBeforeExpiry: z.number().int().min(0).max(8760).optional(),
    googleOAuth: oauthProviderSchema.optional(),
    githubOAuth: oauthProviderSchema.optional(),
    customOAuth: oauthProviderSchema.extend({
      name: z.string().max(40).refine((v) => !/[<>]/.test(v), 'Name cannot contain < or >').optional(),
      authorizeUrl: httpUrl,
      tokenUrl: httpUrl,
      userinfoUrl: httpUrl,
      scope: z.string().max(200).optional(),
    }).optional(),
    microsoftOAuth: oauthProviderSchema.extend({
      tenantId: z.string().regex(/^[A-Za-z0-9.-]*$/, 'Invalid tenant').optional(),
      requireVerifiedEmail: z.boolean().optional(),
    }).optional(),
    smtp: z.object({
      enabled: z.boolean().optional(),
      host: z.string().optional(),
      port: z.number().int().min(1).max(65535).optional(),
      user: z.string().optional(),
      pass: z.string().optional(),
      fromAddress: z.string().optional(),
    }).optional(),
  }).optional(),
  server: z.object({
    cookieSecure: z.enum(['auto', 'on', 'off']).optional(),
    rateLimit: z.object({
      enabled: z.boolean().optional(),
      loginMax: z.number().int().min(1).max(100000).optional(),
      registerMax: z.number().int().min(1).max(100000).optional(),
      mutationMax: z.number().int().min(1).max(10_000_000).optional(),
      readMax: z.number().int().min(1).max(10_000_000).optional(),
      shareMax: z.number().int().min(1).max(10_000_000).optional(),
      errorReportMax: z.number().int().min(1).max(10_000_000).optional(),
      inviteMailMax: z.number().int().min(1).max(10_000_000).optional(),
    }).optional(),
    allowedOrigins: z.array(z.string().refine((v) => /^https?:\/\//i.test(v) && URL.canParse(v), 'Must be an http(s) origin')).max(100).optional(),
    // Off, a hop count, or a comma-separated list of IPs/CIDRs/keywords (loopback, linklocal, uniquelocal).
    trustProxy: z.string().max(500).regex(/^(|false|\d{1,2}|[A-Za-z0-9.:/_, -]+)$/, 'Invalid trust proxy value').optional(),
    captureAuthFailures: z.boolean().optional(),
    errorDedupeMs: z.number().int().min(0).max(86_400_000).optional(),
    redis: redisFields.extend({ enabled: z.boolean() }).partial().optional(),
  }).optional(),
  proxy: z.object({
    allowPrivateTargets: z.boolean().optional()
  }).optional(),
  history: z.object({
    // Positive, bounded integers: a negative or absurd limit would be stored
    // as-is and then break eviction/truncation. 0 means "no limit" for the two
    // retention knobs.
    maxRequestBodyKB: z.number().int().min(1).max(102400).optional(),
    maxTotalPerUserMB: z.number().int().min(1).max(102400).optional(),
    maxRecords: z.number().int().min(0).max(10_000_000).optional(),
    maxTotalPerWorkspaceMB: z.number().int().min(0).max(102400).optional(),
    retentionDays: z.number().int().min(0).max(36500).optional(),
    cleanupPolicy: z.enum(['fifo']).optional(),
  }).optional(),
});

/**
 * POST /api/admin/users. The Add User modal has always posted this shape;
 * the route itself did not exist, so every attempt 404'd and the modal just
 * sat there saying "Failed to create user".
 */
export const createUserSchema = z.object({
  name: z.string().min(1).refine((v) => !/[<>]/.test(v), 'Name cannot contain < or > characters'),
  email: z.string().email(),
  password: z.string().min(8),
  isSuperAdmin: z.boolean().optional(),
}).strict();

export const emptyBodySchema = z.object({}).strict();

export const suspendUserSchema = z.object({
  suspended: z.boolean(),
}).strict();

const workspaceIdList = z.array(z.string().min(1).max(36)).max(10_000).optional();

/** DELETE /api/admin/users/:id: what happens to each workspace only that user is in and that has content. */
export const deleteUserSchema = z.object({
  transferWorkspaceIds: workspaceIdList,
  deleteWorkspaceIds: workspaceIdList,
}).strict();

export const testRedisSchema = redisFields.strict();

export const testSmtpSchema = z.object({
  enabled: z.boolean().optional(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string().optional(),
  pass: z.string().optional(),
  fromAddress: z.string().optional(),
}).strict();

export const systemExportSchema = z.object({
  password: z.string().min(8).max(256),
  currentPassword: z.string().max(1024).optional(),
  includeHistory: z.boolean().optional(),
});
export const workspaceExportSchema = z.object({ password: z.string().min(8).max(256) });
// The body of an import (system backup or workspace export) is the file itself, streamed to disk by the route: nothing to parse here.
export const systemImportSchema = z.any();
