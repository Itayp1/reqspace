/**
 * DOCS-HTML: one self-contained HTML file of a collection's documentation (requests, saved example responses and a
 * Try it form), to mail to people without reqspace. The data comes from GET /share/collection/:id/docs-export, which
 * already removed secrets; the page draws it with textContent at runtime.
 */
import api from '../../api/axios';
import pageCss from './page.css?raw';
import pageJs from './page.js?raw';

export interface DocsExport {
  collection: { name: string; description?: string | null };
  [key: string]: unknown;
}

/** `<` is written as a JSON unicode escape, so no data can close the script tag. */
const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const escHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function buildDocsHtml(data: DocsExport): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escHtml(data.collection.name)} · API documentation</title>
<style>${pageCss}</style>
</head>
<body>
<div id="app"><noscript>This documentation needs JavaScript to show its requests.</noscript></div>
<script type="application/json" id="docs-data">${safeJson(data)}</script>
<script>${pageJs.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

export function docsFileName(collection: string): string {
  return (collection.replace(/[^\p{L}\p{N}._-]+/gu, '_') || 'collection') + '-api-docs.html';
}

export async function downloadDocsHtml(collectionId: string, fileTitle: string, environmentId?: string, folderId?: string) {
  const res = await api.get(`/share/collection/${collectionId}/docs-export`, { params: { ...(environmentId ? { environmentId } : {}), ...(folderId ? { folderId } : {}) } });
  const blob = new Blob([buildDocsHtml(res.data)], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = docsFileName(fileTitle);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
