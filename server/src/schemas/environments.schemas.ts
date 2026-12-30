import { z } from 'zod';
import { ENV_COLORS, ASK_MODES } from '../utils/envSettings';

/** Null clears them (No color / Never). */
const settings = { color: z.enum(ENV_COLORS).nullable().optional(), askBeforeSend: z.enum(ASK_MODES).nullable().optional() };

export const createEnvironmentSchema = z.object({
  name: z.string().min(1),
  variables: z.any().optional(),
  ...settings,
}).strict();

export const updateEnvironmentSchema = z.object({
  name: z.string().min(1).optional(),
  variables: z.any().optional(),
  baseVersion: z.number().int().min(0).optional(),
  ...settings,
}).strict();

export const duplicateEnvironmentSchema = z.object({
  workspaceId: z.string().optional()
}).strict();

export const updateGlobalEnvironmentSchema = z.object({
  variables: z.any(),
  baseVersion: z.number().int().min(0).optional()
}).strict();

// A file variable: the only variable row with a fixed shape (the rest of `variables` stays free-form).
const fileText = z.string().max(255).regex(/^[^\u0000-\u001f\u007f]*$/, 'No control characters');
export const fileVariableSchema = z.object({
  // `temp.` is kept for the temporary file variables of a browser window.
  key: z.string().min(1).refine((k) => !k.startsWith('temp.'), 'A variable name may not start with "temp."'),
  type: z.literal('file').optional(),
  enabled: z.boolean().optional(),
  file: z.object({
    // Without a sha256 the variable is "not set".
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    name: fileText,
    size: z.number().int().min(0).optional(),
    contentType: fileText,
    mode: z.enum(['base64', 'asis']),
  }),
});

export const patchVariableSchema = z.object({
  key: z.string().min(1),
  set: fileVariableSchema.optional(),
  remove: z.literal(true).optional(),
}).strict().refine((b) => !!b.set !== !!b.remove, 'Send either "set" or "remove"');
