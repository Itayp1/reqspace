import dotenv from 'dotenv';

/**
 * Imported first by every entry point. dotenv only fills variables the process does not
 * already have, so values from the environment (pm2, Docker, k8s) always win over .env,
 * and a missing .env is not an error.
 *
 * NODE_ENV defaults to production so a forgotten variable never runs the server in dev
 * mode (open CORS, non-secure cookies, schema alter). `pnpm dev` runs under ts-node-dev,
 * which sets TS_NODE_DEV, and that is the only case that defaults to development.
 */
export function defaultNodeEnv(env: NodeJS.ProcessEnv): string {
  // "prd" is a common name for production; anywhere else it would mean dev mode (schema alter on every start).
  if (/^(prd|production)$/i.test((env.NODE_ENV || '').trim())) return 'production';
  return env.NODE_ENV || (env.TS_NODE_DEV ? 'development' : 'production');
}

dotenv.config();
process.env.NODE_ENV = defaultNodeEnv(process.env);
