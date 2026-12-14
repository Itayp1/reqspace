// Runs xmllint (libxml2 compiled to WebAssembly) in a Web Worker. Loaded lazily: nothing here is in the main bundle.
// The worker has no filesystem or network access: every schema file is handed over in memory.

export class ValidatorUnavailable extends Error {
  kind: 'load' | 'timeout';
  constructor(kind: 'load' | 'timeout', message: string) { super(message); this.kind = kind; }
}

const TIMEOUT_MS = 15000;
const MESSAGE_KEY = 'xmllint-wasm';
// 1 page = 64 KiB: 16 MiB to start, 64 MiB at most.
const INITIAL_PAGES = 256;
const MAX_PAGES = 1024;

/** `schemaError`: the schema set did not compile, so nothing was validated (the first compiler message). */
export interface XsdRun { valid: boolean; errors: { rawMessage: string }[]; stderr: string; schemaError?: string; parseError?: { line?: number; message: string } }

/**
 * A failed xmllint run (exit code other than 0, 3, 4): the schema set did not compile, the payload did not parse
 * ("payload.xml:4: parser error : ..."), or the validator itself failed.
 */
export function classifyXmllintExit(exitCode: number, stderr: string): { schemaError: string } | { parseError: { line?: number; message: string } } | { failure: string } {
  const text = String(stderr ?? '').trim();
  if (/Schemas parser error|failed to compile|Failed to parse the XML resource/i.test(text)) return { schemaError: text.split('\n').find((l) => /Schemas parser error|failed to compile|Failed to parse the XML resource/i.test(l)) ?? text.split('\n')[0] };
  const p = /^[^:\n]*\.xml:(\d+): parser error : (.*)$/m.exec(text);
  if (p) return { parseError: { line: Number(p[1]), message: p[2].trim() } };
  return { failure: (text || String(exitCode)).split('\n')[0] };
}

/** One worker per run (the library's wasm module keeps its output between runs); terminated afterwards. */
export async function runXsd(schema: { root: string; files: Record<string, string> }, xmlName: string, xml: string): Promise<XsdRun> {
  let Ctor: new () => Worker;
  try {
    Ctor = (await import('xmllint-wasm/xmllint-browser.mjs?worker')).default;
  } catch (e) {
    throw new ValidatorUnavailable('load', `The XML validator could not be loaded (${(e as Error)?.message || 'network error'})`);
  }
  return new Promise<XsdRun>((resolve, reject) => {
    let worker: Worker;
    try { worker = new Ctor(); } catch (e) { reject(new ValidatorUnavailable('load', `The XML validator could not start (${(e as Error)?.message || 'worker error'})`)); return; }
    const done = (fn: () => void) => { clearTimeout(timer); worker.terminate(); fn(); };
    const timer = setTimeout(() => done(() => reject(new ValidatorUnavailable('timeout', 'The XML validator did not answer within 15 seconds'))), TIMEOUT_MS);
    worker.onerror = (ev) => done(() => reject(new ValidatorUnavailable('load', `The XML validator failed to start (${ev.message || 'worker error'})`)));
    worker.onmessage = (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || d[MESSAGE_KEY] !== true) return;
      done(() => {
        // xmllint exit codes: 0 valid, 3 and 4 = validation errors; anything else is a failure to run or to compile the schema.
        if (d.exitCode === 0) resolve({ valid: true, errors: [], stderr: d.stderr });
        else if (d.exitCode === 3 || d.exitCode === 4) resolve({ valid: false, errors: splitXmllintErrors(d.stderr), stderr: d.stderr });
        else {
          const c = classifyXmllintExit(d.exitCode, d.stderr);
          if ('failure' in c) reject(new ValidatorUnavailable('load', `The XML validator stopped (${c.failure})`));
          else resolve({ valid: false, errors: [], stderr: d.stderr, ...c });
        }
      });
    };
    worker.postMessage({
      [MESSAGE_KEY]: true,
      inputFiles: [{ fileName: xmlName, contents: xml }, ...Object.entries(schema.files).map(([fileName, contents]) => ({ fileName, contents }))],
      args: ['--schema', schema.root, '--noout', xmlName],
      initialMemory: INITIAL_PAGES,
      maxMemory: MAX_PAGES,
    });
  });
}

// "file.xml validates" / "file.xml fails to validate" are the last lines; every error starts with "file:line: " and
// continues on the next lines when the value it quotes has a newline in it.
export function splitXmllintErrors(stderr: string): { rawMessage: string }[] {
  const out: string[] = [];
  for (const l of String(stderr).split('\n')) {
    if (/ (validates|fails to validate)$/.test(l)) continue;
    if (/^[^\s:]+:\d+: /.test(l) || /^warning\s*:/.test(l) || !out.length) { if (l.trim()) out.push(l); } else out[out.length - 1] += '\n' + l;
  }
  return out.map((m) => ({ rawMessage: m.replace(/\s+$/, '') }));
}
