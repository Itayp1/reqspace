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
}).strict();

export const forkShareSchema = z.object({
  workspaceId: z.string().min(1)
}).strict();

export const unlockShareSchema = z.object({ code: z.string().min(1).max(64) }).strict();

export const resetShareSchema = z.object({
  action: z.enum(['unlock', 'new-code']),
  code: z.string().min(4).max(12).optional(),
}).strict();
