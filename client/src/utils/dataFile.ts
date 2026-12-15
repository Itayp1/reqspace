/** Iteration data files of the collection runner (app and command line). */

/** RFC 4180 CSV: quoted fields (commas, newlines, "" escapes), CRLF/LF, BOM, blank lines. */
export function parseCsv(input: string): Record<string, string>[] {
  const text = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(c => c.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0].map(h => h.trim());
  return nonEmpty.slice(1).map(values => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = values[i] ?? ''; });
    return obj;
  });
}

export const MAX_ITERATIONS = 1000;

/** The rows of a .json or .csv data file; throws with a message for the user. */
export function parseDataFile(name: string, text: string): Record<string, any>[] {
  const lower = name.toLowerCase();
  let rows: Record<string, any>[];
  if (lower.endsWith('.json')) {
    rows = JSON.parse(text.replace(/^﻿/, ''));
    if (!Array.isArray(rows) || !rows.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
      throw new Error('JSON data file must be an array of objects');
    }
  } else if (lower.endsWith('.csv')) {
    rows = parseCsv(text);
  } else {
    throw new Error('Unsupported data file type (use .json or .csv)');
  }
  if (rows.length === 0) throw new Error('Data file has no rows');
  if (rows.length > MAX_ITERATIONS) throw new Error(`Data file has more than ${MAX_ITERATIONS} rows`);
  return rows;
}

/** Shown when picking a data file replaced the iterations the user had typed. */
export const iterationsNote = (typed: number, rows: number, fileName: string) => (typed === rows ? '' : `Iterations set to ${rows}, the rows of ${fileName}`);

/** Warning when the iterations outnumber the data rows: the extra ones run without data. */
export function noDataRowsNote(iterations: number, rows: number): string {
  if (iterations <= rows) return '';
  return iterations === rows + 1 ? `Iteration ${iterations} has no data row` : `Iterations ${rows + 1}-${iterations} have no data row`;
}

/** What the runner says when the chosen data file cannot be used (a short reason, never the raw parser text). */
export function dataFileProblem(name: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  const reason = err instanceof SyntaxError ? 'not valid JSON' : raw || 'unknown format';
  return `${name} could not be read: ${reason}. Remove it or choose another file.`;
}
