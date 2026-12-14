/**
 * Descriptions (docs/plans/descriptions-spec.md): the drawn Markdown and the one editor (Write / Preview) used by the
 * request's Description tab and the Description tab of Edit settings (collection, folder).
 */
import { useMemo } from 'react';
import { renderDescription, DESCRIPTION_LIMIT, DESCRIPTION_WARN_AT } from '../../utils/markdown';

/** A description drawn with the safe Markdown subset (sanitised by DOMPurify). Nothing for an empty one. */
export function Markdown({ text, testId, className = '' }: { text?: string | null; testId?: string; className?: string }) {
  const html = useMemo(() => renderDescription(text), [text]);
  if (!html) return null;
  // The HTML is the renderer's escaped output, sanitised by DOMPurify with an allow-list (utils/markdown.ts).
  return <div data-testid={testId} dir="auto" className={`md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

const n0 = (n: number) => n.toLocaleString('en-US');
/** The counter under the editor: empty below 90,000 characters. */
export const descriptionCounter = (len: number) =>
  len > DESCRIPTION_LIMIT ? `Too long: ${n0(len)} / ${n0(DESCRIPTION_LIMIT)}. Shorten it to save.` : len >= DESCRIPTION_WARN_AT ? `${n0(len)} / ${n0(DESCRIPTION_LIMIT)}` : '';
export const DESCRIPTION_TOO_LONG = `The description is longer than ${n0(DESCRIPTION_LIMIT)} characters.`;

export type DescriptionMode = 'write' | 'preview';

/** Write / Preview of the request descriptions, per tab, while the tab stays open (not saved). */
export const requestDescriptionMode = new Map<string, DescriptionMode>();

/** Brings the request's Description tab to the front (the breadcrumb summary, a refused save); `write` opens it in Write. */
export function openRequestDescription(tabId?: string, write = false) {
  if (tabId && write) requestDescriptionMode.set(tabId, 'write');
  window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Description' }));
}

const PLACEHOLDER = {
  request: 'Add a description so people know what this request does.',
  collection: 'Add a description so people know what this collection is for.',
  folder: 'Add a description so people know what this folder is for.',
};

interface EditorProps {
  value: string;
  onChange: (v: string) => void;
  kind: 'request' | 'collection' | 'folder';
  /** false: the drawn text only (viewers). */
  editable: boolean;
  mode: DescriptionMode;
  onMode: (m: DescriptionMode) => void;
  /** 'desc' (request) or 'group-desc' (Edit settings). */
  testBase: 'desc' | 'group-desc';
}

const segBtn = (on: boolean) => `h-7 px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 ${on ? 'bg-hover text-text font-semibold' : 'bg-background text-text-muted hover:text-text'}`;

export function DescriptionEditor({ value, onChange, kind, editable, mode, onMode, testBase }: EditorProps) {
  if (!editable) {
    return value.trim()
      ? <div className="max-w-3xl"><Markdown text={value} testId={`${testBase}-readonly`} /></div>
      : <p data-testid={`${testBase}-empty`} className="text-sm text-text-muted">No description yet.</p>;
  }
  const len = value.length;
  const over = len > DESCRIPTION_LIMIT;
  const counter = descriptionCounter(len);
  return (
    <div data-testid={`${testBase}-editor`} className="flex flex-col gap-2 h-full min-h-0">
      <div className="flex items-center gap-2.5 flex-wrap">
        <div role="tablist" aria-label="Description mode" className="inline-flex border border-border rounded-md overflow-hidden">
          <button type="button" role="tab" aria-selected={mode === 'write'} data-testid={`${testBase}-write`} onClick={() => onMode('write')} className={segBtn(mode === 'write')}>Write</button>
          <button type="button" role="tab" aria-selected={mode === 'preview'} data-testid={`${testBase}-preview-tab`} onClick={() => onMode('preview')} className={`${segBtn(mode === 'preview')} border-l border-border`}>Preview</button>
        </div>
        <span className="text-xs text-text-muted">Shown in the docs and on shared links.</span>
      </div>
      {mode === 'write' ? (
        <textarea
          data-testid={`${testBase}-input`}
          aria-label="Description"
          dir="auto"
          spellCheck
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={PLACEHOLDER[kind]}
          className="flex-1 min-h-[200px] w-full resize-y border border-border rounded-md px-3 py-2.5 font-mono text-[13px] leading-[1.55] bg-background text-text placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-primary/40"
        />
      ) : (
        <div data-testid={`${testBase}-preview`} className="flex-1 min-h-[200px] border border-border rounded-md px-3.5 py-2.5 overflow-auto bg-background">
          {value.trim() ? <Markdown text={value} testId={`${testBase}-rendered`} /> : <span className="text-sm text-text-muted">Nothing to preview yet.</span>}
        </div>
      )}
      <div className="flex gap-3 flex-wrap text-xs text-text-muted">
        {mode === 'write' && (
          <span>Formatting: <code># Heading</code> <code>**bold**</code> <code>*italic*</code> <code>- list</code> <code>`code`</code> <code>[link](https://…)</code></span>
        )}
        <span data-testid={`${testBase}-count`} role={over ? 'alert' : undefined} className={`ml-auto ${over ? 'text-danger font-semibold' : ''}`}>{counter}</span>
      </div>
    </div>
  );
}
