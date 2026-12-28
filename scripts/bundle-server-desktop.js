#!/usr/bin/env node
// The desktop app's copy of the server: a few bundled files instead of server/node_modules (about 25,000 files, most of
// them build tools), which made install, unpacking and every start slow. Output: server/dist-desktop, shipped as resources/server.
// SQLite only: the desktop app never uses another database. The Docker image keeps using server/dist.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createRequire } = require('module');

const root = path.resolve(__dirname, '..');
const server = path.join(root, 'server');
const src = path.join(server, 'src');
const out = path.join(server, 'dist-desktop');
// The bundler that ships with vite, a dependency of the client.
const { rolldown } = createRequire(fs.realpathSync(path.join(root, 'client', 'node_modules', 'vite', 'package.json')))('rolldown');
const fromServer = createRequire(path.join(server, 'package.json'));

// Loaded by path or by a computed name, so they stay real packages.
const EXTERNAL = ['sqlite3', 'swagger-ui-dist'];

// Bundled code moves to dist/index.js or dist/chunks/; paths built from __dirname / __filename must still start where the source file was.
const keepDirname = {
  name: 'keep-dirname',
  transform(code, id) {
    const file = path.resolve(id.split('?')[0]);
    if (file === path.join(src, 'index.ts')) {
      // The bundler may put this module in a chunk, where it is never require.main; this build is only ever started.
      if (!code.includes('require.main === module')) throw new Error('server/src/index.ts: the "require.main === module" start check is gone; update this script');
      code = code.replace('require.main === module', 'true');
    }
    if (!file.startsWith(src + path.sep) || !/\b__(dirname|filename)\b/.test(code)) return null;
    const rel = path.relative(src, file).replace(/\\/g, '/').replace(/\.ts$/, '.js');
    return code
      .replace(/\b__dirname\b/g, `require('path').join(process.env.REQSPACE_SERVER_DIST!, ${JSON.stringify(path.posix.dirname(rel))})`)
      .replace(/\b__filename\b/g, `require('path').join(process.env.REQSPACE_SERVER_DIST!, ${JSON.stringify(rel)})`);
  },
};

function copyPackage(name, from, keep) {
  const pkgFile = createRequire(from).resolve(`${name}/package.json`);
  const dir = path.dirname(fs.realpathSync(pkgFile));
  const to = path.join(out, 'node_modules', name);
  for (const f of ['package.json', ...keep]) fs.cpSync(path.join(dir, f), path.join(to, f), { recursive: true });
  return path.join(dir, 'package.json');
}

// Starts the result on a new database, the way main.js does: the Electron e2e tests run unpackaged and never use this build.
async function checkItStarts() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reqspace-bundle-'));
  const port = await new Promise((resolve) => {
    const s = require('net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  let log = '';
  const child = spawn(process.execPath, [path.join(out, 'dist', 'index.js'), '--offline'], {
    cwd: dir,
    env: {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', PORT: String(port), DB_CONNECTION_STRING: '',
      DB_STORAGE_PATH: path.join(dir, 'check.sqlite'), JWT_SECRET: 'c'.repeat(64), CERT_ENCRYPTION_KEY: 'c'.repeat(64), REQSPACE_OFFLINE_SECRET: 'c'.repeat(64),
    },
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  let ok = false;
  for (const end = Date.now() + 60000; !ok && Date.now() < end && child.exitCode === null;) {
    await new Promise((r) => setTimeout(r, 100));
    ok = await fetch(`http://127.0.0.1:${port}/api/health`).then(async (r) => r.ok && (await r.json()).status === 'ok').catch(() => false);
  }
  child.kill();
  await exited;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  if (!ok) throw new Error('The bundled desktop server did not start:\n' + log.slice(-3000));
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  const migrations = fs.readdirSync(path.join(src, 'db', 'migrations')).filter((f) => f.endsWith('.ts'));
  const input = { index: path.join(src, 'index.ts') };
  // Umzug finds the migrations by file name (and records those names in the database), so each stays its own file.
  for (const f of migrations) input[`db/migrations/${f.slice(0, -3)}`] = path.join(src, 'db', 'migrations', f);

  const bundle = await rolldown({ input, platform: 'node', external: EXTERNAL, plugins: [keepDirname], cwd: server });
  await bundle.write({
    dir: path.join(out, 'dist'), format: 'cjs', exports: 'named', minify: { compress: true, mangle: false },
    entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js',
    // Every entry can be started or loaded first, so each sets the folder the paths above start from.
    // The compiled-code cache (NODE_COMPILE_CACHE, main.js) is written on a clean exit only, and Windows ends the server by force: write it once started.
    banner: (chunk) => (chunk.fileName === 'index.js' ? "process.env.REQSPACE_SERVER_DIST = __dirname; setTimeout(() => require('module').flushCompileCache?.(), 4000).unref();" : ''),
  });
  await bundle.close();

  const sqlite = copyPackage('sqlite3', path.join(server, 'package.json'), ['lib', 'build/Release/node_sqlite3.node']);
  const bindings = copyPackage('bindings', sqlite, ['bindings.js']);
  copyPackage('file-uri-to-path', bindings, ['index.js']);
  const swagger = path.dirname(fromServer.resolve('swagger-ui-dist/package.json'));
  copyPackage('swagger-ui-dist', path.join(server, 'package.json'), fs.readdirSync(swagger).filter((f) => /\.(js|css|html|png)$/.test(f) && !/es-bundle/.test(f)));
  fs.cpSync(path.join(server, 'assets'), path.join(out, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(server, 'package.json'), path.join(out, 'package.json'));

  const files = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  const bytes = files.reduce((n, e) => n + fs.statSync(path.join(e.parentPath, e.name)).size, 0);
  console.log(`server/dist-desktop: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB`);
  await checkItStarts();
}

// electron-builder runs it before packing (package.json "beforePack"); `node scripts/bundle-server-desktop.js` runs it alone.
module.exports = main;
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
