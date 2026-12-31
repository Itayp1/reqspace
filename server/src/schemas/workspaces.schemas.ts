import { z } from 'zod';

export const createWorkspaceSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  isPublic: z.boolean().optional()
}).strict();

export const duplicateWorkspaceSchema = z.object({
  name: z.string().min(1),
  includeCollections: z.boolean().optional(),
  includeEnvironments: z.boolean().optional(),
  includeSecretValues: z.boolean().optional(),
  includeMembers: z.boolean().optional(),
}).strict();

export const updateWorkspaceSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  isPublic: z.boolean().optional()
}).strict();

export const addWorkspaceMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  role: z.enum(['limited', 'viewer', 'editor', 'owner'])
}).strict();

export const createInviteLinkSchema = z.object({
  role: z.enum(['limited', 'viewer', 'editor', 'owner']),
  singleUse: z.boolean(),
  expiresIn: z.enum(['1h', '1d']),
  /** A collection invite's link: joins as Limited with this collection only. */
  collectionId: z.string().uuid().optional(),
  access: z.enum(['viewer', 'editor']).optional(),
}).strict().refine((v) => !v.collectionId === !v.access && (!v.collectionId || v.role === 'limited'), 'A collection link is for a limited member, with the access to the collection');

export const updateWorkspaceMemberSchema = z.object({
  role: z.enum(['limited', 'viewer', 'editor', 'owner'])
}).strict();

export const addScriptHostSchema = z.object({
  host: z.string().min(1).max(300),
  source: z.enum(['manual', 'approved']).optional(),
}).strict();
