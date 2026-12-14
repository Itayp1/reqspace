import { z } from 'zod';

const KEY_RE = /^[A-Za-z0-9_.-]{1,128}$/;

// One row of the creator's table. `include: false` keeps the key out of the link altogether.
// An empty or null value, or `prompt: true`, means the recipient types it in.
const shareVariableItem = z.object({
  key: z.string().regex(KEY_RE, 'Variable names use letters, digits, _ . - (max 128)'),
  include: z.boolean().optional(),
  value: z.string().max(4096).nullable().optional(),
  prompt: z.boolean().optional(),
  secret: z.boolean().optional(), // custom mode only: mask on the recipient page and require the opt-in
}).strict();

// A server the visitor can choose (public-link-clarity §4): a typed address, or an environment whose host variable the
// server reads at creation. Only the address differs per server.
const shareServer = z.object({
  name: z.string().trim().min(1).max(40),
  address: z.string().trim().max(2048).regex(/^https?:\/\/[^\s/?#]+[^\s]*$/i, 'An address starts with http:// or https://').optional(),
  environmentId: z.string().min(1).max(36).optional(),
  live: z.boolean().optional(),
  default: z.boolean().optional(),
}).strict().refine(s => !!s.address !== !!s.environmentId, 'Give each server an address or an environment');

export const createShareSchema = z.object({
  // Only the three presets the dialog offers; the old 1..365 range and the silent default of 7 are gone.
  expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]),
  // The private label is now the public Note shown to recipients.
  label: z.string().trim().max(120).optional(),
  showName: z.boolean().optional(),
  // On by default: a random 6-digit code. `enabled: false` is the "anyone with the link" choice; `code` is the creator's own.
  accessCode: z.object({ enabled: z.boolean().default(true), code: z.string().min(4).max(12).optional() }).strict().optional(),
  variables: z.object({
    mode: z.enum(['none', 'environment', 'custom']),
    environmentId: z.string().min(1).max(36).optional(),
    items: z.array(shareVariableItem).max(50).default([]),
    allowSecretKeys: z.array(z.string().max(128)).max(50).optional(),
  }).strict().optional(),
  servers: z.object({
    hostVariable: z.string().regex(KEY_RE).default('baseUrl'),
    items: z.array(shareServer).min(1).max(3),
  }).strict()
    .refine(s => new Set(s.items.map(i => i.name.toLowerCase())).size === s.items.length, 'Server names must differ')
    .refine(s => s.items.filter(i => i.default).length <= 1, 'Only one server can be the default')
    .optional(),
}).strict();

export const forkShareSchema = z.object({
  workspaceId: z.string().min(1)
}).strict();

export const unlockShareSchema = z.object({ code: z.string().min(1).max(64) }).strict();

export const resetShareSchema = z.object({
  action: z.enum(['unlock', 'new-code']),
  code: z.string().min(4).max(12).optional(),
}).strict();
