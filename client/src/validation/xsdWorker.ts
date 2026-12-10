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
export interface XsdRun { valid: boolean; errors: { rawMessage: string }[]; stderr: string; schemaError?: string }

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
        else if (d.exitCode === 3 || d.exitCode === 4) resolve({ valid: false, errors: lines(d.stderr), stderr: d.stderr });
        else if (/Schemas parser error|failed to compile|Failed to parse the XML resource/i.test(d.stderr)) resolve({ valid: false, errors: [], stderr: d.stderr, schemaError: String(d.stderr).trim().split('\n')[0] });
        else reject(new ValidatorUnavailable('load', `The XML validator stopped (${String(d.stderr || d.exitCode).trim().split('\n')[0]})`));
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

// "file.xml validates" / "file.xml fails to validate" are the last lines; the rest are one error per line.
const lines = (stderr: string) => String(stderr).split('\n').filter((l) => l.trim() && !/ (validates|fails to validate)$/.test(l)).map((rawMessage) => ({ rawMessage }));
