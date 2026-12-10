import { z } from 'zod';

export const importCurlSchema = z.object({
  curl: z.string(),
  workspaceId: z.string()
}).strict();

export const importRawHttpSchema = z.object({
  raw: z.string(),
  workspaceId: z.string()
}).strict();

// Either the legacy single document (`wsdl`) or a bundle the client collected (`files`, `main` names one of them).
// The client fetches every URL from the user's machine; the server never does.
export const wsdlBundleFileSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(500),
  url: z.string().max(4000).optional(),
  content: z.string().max(5_000_000),
}).strict();

export const importWsdlSchema = z.object({
  wsdl: z.string().min(1).max(5_000_000).optional(),
  workspaceId: z.string(),
  name: z.string().trim().min(1).max(255).optional(),
  sourceUrl: z.string().max(4000).optional(),
  main: z.string().max(64).optional(),
  files: z.array(wsdlBundleFileSchema).min(1).max(50).optional(),
}).strict();

/** One entry of a collection file's `_reqspace.schemas`. Unknown fields (an `id`) are dropped, never used. */
export const collectionFileSchemaSchema = z.object({
  key: z.string().min(1).max(64),
  kind: z.literal('wsdl'),
  name: z.string().min(1).max(255),
  sourceUrl: z.string().max(4000).nullish(),
  sourceKind: z.enum(['url', 'file', 'paste']).nullish(),
  files: z.array(wsdlBundleFileSchema).min(1).max(50),
});

export const importCollectionSchema = z.object({
  workspaceId: z.string(),
  collection: z.any()
}).strict();
