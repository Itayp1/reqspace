import { Request, Response, NextFunction, RequestHandler } from 'express';
import { z, ZodTypeAny } from 'zod';
import { noteRouteError } from '../utils/errorReporter';

export function validate(schema: ZodTypeAny): RequestHandler {
  // the schema stays readable on the middleware for the OpenAPI document (utils/openapi.ts)
  return Object.assign(validateMiddleware, { schema });
  function validateMiddleware(req: Request, res: Response, next: NextFunction) {
    try {
      // only strict() if it's an object schema, else just parse
      const isObject = schema instanceof z.ZodObject;
      // An explicit .passthrough() schema is respected; everything else is forced strict.
      const passthrough = isObject && (schema as any).def.catchall?.def.type === 'unknown';
      const parsed = isObject && !passthrough ? (schema as any).strict().safeParse(req.body) : schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ 
          message: 'Invalid request body', 
          issues: parsed.error.issues 
        });
      }
      req.body = parsed.data;
      next();
    } catch (err: any) {
      noteRouteError(res, err);
      return res.status(500).json({ message: 'Validation error', error: err.message });
    }
  }
}
