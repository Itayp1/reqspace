#!/usr/bin/env node
// Makes one self-contained HTML from a docs/plans/<feature>-prototype.html (inlines proto/base.css and proto/base.js),
// for sending or opening without the docs/plans folder. Usage: node scripts/proto-inline.mjs <prototype.html> [out.html]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';

const src = process.argv[2];
if (!src) { console.error('usage: node scripts/proto-inline.mjs <prototype.html> [out.html]'); process.exit(1); }
const dir = dirname(resolve(src));
const out = process.argv[3] || resolve(tmpdir(), basename(src).replace(/\.html$/, '.standalone.html'));
const read = (p) => readFileSync(resolve(dir, p), 'utf8');
const html = readFileSync(src, 'utf8')
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, p) => `<style>\n${read(p)}\n</style>`)
  .replace(/<script src="([^"]+)"><\/script>/g, (_, p) => `<script>\n${read(p).replace(/<\/script/gi, '<\\/script')}\n</script>`);
writeFileSync(out, html);
console.log(out);
