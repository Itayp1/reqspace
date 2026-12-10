// The command-line runner (dist-cli/): `pnpm run build:cli`. Everything is bundled, so the output runs with Node alone.
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => (mode === 'sandbox'
  // The script sandbox, the same worker.ts the app runs, as one classic script.
  ? {
    publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: 'dist-cli',
      emptyOutDir: true,
      lib: { entry: join(here, 'src/sandbox/worker.ts'), formats: ['iife'], name: 'reqspaceSandbox', fileName: () => 'sandbox-worker.js' },
    },
  }
  : {
    publicDir: false,
    ssr: { noExternal: true },
    plugins: [{
      name: 'sandbox-child',
      writeBundle(options) { copyFileSync(join(here, 'src/cli/sandboxChild.cjs'), resolve(here, options.dir!, 'sandboxChild.cjs')); },
    }],
    build: {
      ssr: join(here, 'src/cli/main.ts'),
      outDir: 'dist-cli',
      emptyOutDir: false,
      target: 'node22',
      rollupOptions: { output: { entryFileNames: 'reqspace.mjs', banner: '#!/usr/bin/env node' } },
    },
  }
));
