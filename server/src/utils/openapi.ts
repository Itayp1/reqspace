import type { Router } from 'express';
import { z, type ZodTypeAny } from 'zod';

/**
 * OpenAPI 3.1 for the user API, built from the live Express routers, so it cannot drift from the code.
 * A request body schema comes from the zod schema that validate() tagged on its middleware.
 * Only what a regular user does: auth/session and admin routers are not passed in.
 */
export function buildOpenApi(mounts: [prefix: string, router: Router][], version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [prefix, router] of mounts) {
    for (const layer of (router as any).stack) {
      const route = layer.route;
      if (!route || typeof route.path !== 'string') continue;
      const full = (prefix + route.path).replace(/\/$/, '') || '/';
      const params = [...full.matchAll(/:(\w+)/g)].map((m) => m[1]);
      const key = full.replace(/:(\w+)/g, '{$1}');
      const schema: ZodTypeAny | undefined = route.stack.map((l: any) => l.handle?.schema).find(Boolean);
      for (const method of Object.keys(route.methods)) {
        if (method === '_all') continue;
        const op: Record<string, unknown> = {
          tags: [prefix === '/api' ? route.path.split('/')[1] : prefix.split('/')[2]],
          responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in or bad token' }, 403: { description: 'No permission' } },
        };
        if (params.length) op.parameters = params.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
        if (schema) {
          let json: unknown;
          try { json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }); } catch { json = {}; }
          op.requestBody = { required: true, content: { 'application/json': { schema: json } } };
        }
        (paths[key] ??= {})[method] = op;
      }
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'reqSpace API',
      version,
      description: 'The same API the app uses. Authenticate with an access token (Settings > Access tokens): `Authorization: Bearer <token>`. The token has the live permissions of the user who created it. Requests are never sent from the server: run them from your own machine.',
    },
    servers: [{ url: '/' }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearerAuth: [] }],
    paths,
  };
}
