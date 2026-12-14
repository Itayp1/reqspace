/**
 * The one safe Markdown renderer of descriptions (docs/plans/descriptions-spec.md): the editor's Preview, View
 * Documentation, the public share page and the downloaded docs HTML all draw with it.
 *
 * Subset: headings (# .. ######, four sizes), paragraphs and line breaks, **bold**, *italic*, bulleted and numbered
 * lists (one level), ~~strikethrough~~, links (http, https, mailto only; new tab), inline `code`, fenced code blocks, > blockquotes, GFM pipe tables.
 * Everything is escaped first, so raw HTML shows as typed; an image shows as a link labelled with its alt text (or its address) and is never loaded;
 * `{{variables}}` stay as typed. The result then goes through DOMPurify with an allow-list of exactly those tags.
 */
import DOMPurify from 'dompurify';

/** Edits from the app and the API are limited to this; imported descriptions are kept whole. */
export const DESCRIPTION_LIMIT = 100_000;
/** The character counter shows from here. */
export const DESCRIPTION_WARN_AT = 90_000;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const unesc = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e as string]!));

const SAFE_URL = /^(https?:|mailto:)/i;
const LINK_ATTRS = 'target="_blank" rel="noopener noreferrer nofollow"';

/** Inline marks of one line of (not yet escaped) text. */
function inline(src: string): string {
  const keep: string[] = [];
  const hold = (html: string) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = esc(src.replace(/\u0000/g, ''));
  s = s.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  // Links, and images drawn as a link to the picture (never loaded). A scheme other than http/https/mailto: plain text.
  // The address may hold balanced parentheses (https://x.test/a_(b)).
  s = s.replace(/(!?)\[([^\]]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^)]*&quot;)?\s*\)/g,(_all, img: string, text: string, url: string) => {
    const label = text || (img ? `Image: ${url}` : url);
    if (!SAFE_URL.test(unesc(url).trim())) return hold(emphasis(label));
    return hold(`<a href="${url}" ${LINK_ATTRS}>${emphasis(label)}</a>`);
  });
  s = emphasis(s);
  // A held link can hold held code: restore until none is left.
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  return s;
}

function emphasis(s: string): string {
  return s
    .replace(/\*\*(?=\S)([^*]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([^_]*?\S)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*(?=[^*\s])([^*]*?[^*\s])?\*(?!\*)/g, (all, pre, body) => (body === undefined ? all : `${pre}<em>${body}</em>`))
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?=[^\w]|$)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([^~]*?\S)~~/g, '<del>$1</del>');
}

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^\s*([-*+]|\d{1,9}[.)])\s+/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Cells of one table row; `\|` is a literal bar. */
function cells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

const isTableStart = (lines: string[], i: number) =>
  lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')
  && cells(lines[i]).length === cells(lines[i + 1]).length;

/** Markdown to HTML (escaped, not yet sanitised). Use `renderDescription` to show it. */
export function markdownToHtml(src: string | null | undefined): string {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(FENCE);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = l.match(HEADING);
    if (h) {
      const lv = Math.min(h[1].length, 4);
      out.push(`<h${lv}>${inline(h[2])}</h${lv}>`);
      i++;
      continue;
    }
    if (isTableStart(lines, i)) {
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const row = (cs: string[], tag: 'th' | 'td') => `<tr>${align.map((a, k) => `<${tag}${a ? ` class="al-${a}"` : ''}>${inline(cs[k] ?? '')}</${tag}>`).join('')}</tr>`;
      const head = row(cells(lines[i]), 'th');
      const body: string[] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) body.push(row(cells(lines[i++]), 'td'));
      out.push(`<table><thead>${head}</thead>${body.length ? `<tbody>${body.join('')}</tbody>` : ''}</table>`);
      continue;
    }
    if (QUOTE.test(l)) {
      const q: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) q.push(inline(lines[i++].replace(QUOTE, '')));
      out.push(`<blockquote><p>${q.join('<br>')}</p></blockquote>`);
      continue;
    }
    if (ITEM.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[] = [];
      while (i < lines.length && ITEM.test(lines[i]) && /^\s*\d/.test(lines[i]) === ordered) items.push(`<li>${inline(lines[i++].replace(ITEM, ''))}</li>`);
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !QUOTE.test(lines[i]) && !ITEM.test(lines[i]) && !isTableStart(lines, i)) para.push(inline(lines[i++]));
    out.push(`<p>${para.join('<br>')}</p>`);
  }
  return out.join('');
}

const ALLOWED_TAGS = ['h1', 'h2', 'h3', 'h4', 'p', 'br', 'strong', 'em', 'del', 'ul', 'ol', 'li', 'blockquote', 'a', 'code', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td'];
let hooked = false;

/** The drawn description: rendered, then sanitised by DOMPurify (allow-list), links forced to a new tab. */
export function renderDescription(src: string | null | undefined): string {
  const html = markdownToHtml(src);
  if (!html) return '';
  if (!hooked) {
    hooked = true;
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      // `class` only carries a table cell's alignment.
      if (node.hasAttribute?.('class') && !/^al-(left|center|right)$/.test(node.getAttribute('class') ?? '')) node.removeAttribute('class');
      if (node.nodeName !== 'A') return;
      const href = node.getAttribute('href') ?? '';
      if (!SAFE_URL.test(href.trim())) node.removeAttribute('href');
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    });
  }
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
    ALLOWED_URI_REGEXP: SAFE_URL,
    ALLOW_DATA_ATTR: false,
  });
}

/** The first readable line of a description with the Markdown marks removed (the request's breadcrumb summary). */
export function descriptionSummary(src: string | null | undefined): string {
  const lines = String(src ?? '').replace(/\r/g, '').split('\n');
  let inFence = false;
  for (const raw of lines) {
    if (FENCE.test(raw)) { inFence = !inFence; continue; }
    if (inFence || !raw.trim() || TABLE_SEP.test(raw)) continue;
    return raw
      .replace(/^ {0,3}#{1,6}\s+/, '')
      .replace(QUOTE, '')
      .replace(ITEM, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*`]+/g, '')
      .replace(/(^|\s)_+|_+(?=\s|$)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}
