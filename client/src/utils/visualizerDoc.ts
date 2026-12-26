/**
 * The srcdoc of the Visualizer frame (sandbox="allow-scripts"). Its own policy, on top of the page's: nothing from the
 * network, and only the two scripts of this app. The origin is spelled out: 'self' means nothing in a sandboxed frame.
 */
export function visualizerDoc(template: unknown, data: unknown, origin: string): string {
  // Escaping "<" keeps a "</script>" in the template or data from ending its block.
  const json = (id: string, value: unknown) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;
  const csp = `default-src 'none'; script-src ${origin} 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <style>body { font-family: sans-serif; padding: 10px; margin: 0; }</style>
</head>
<body>
  <div id="root"></div>
  ${json('template', template ?? '')}
  ${json('data', data || {})}
  <script src="${origin}/handlebars.min.js"></script>
  <script src="${origin}/visualizer.js"></script>
</body>
</html>`;
}
