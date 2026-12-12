/** A raw HTTP message (request line, headers, body) as a request. Pure: the server route and the guest import both call it. */
export function parseRawHttp(raw: string) {
  const lines = raw.split(/\r?\n/);
  if (lines.length === 0) return null;

  const firstLine = lines[0].split(' ');
  const method = firstLine[0] || 'GET';
  let url = firstLine[1] || '';

  const headers: any[] = [];
  let i = 1;
  let host = '';
  
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      break;
    }
    const splitIdx = line.indexOf(':');
    if (splitIdx > 0) {
      const key = line.substring(0, splitIdx).trim();
      const value = line.substring(splitIdx + 1).trim();
      if (key.toLowerCase() === 'host') host = value;
      headers.push({ key, value, enabled: true });
    }
  }

  let body = lines.slice(i).join('\n');
  // A chunked body is sent un-chunked by the client, so decode it and drop the
  // header that describes framing that no longer exists.
  const chunkedIdx = headers.findIndex(h => h.key.toLowerCase() === 'transfer-encoding' && /chunked/i.test(h.value));
  if (chunkedIdx !== -1) {
    headers.splice(chunkedIdx, 1);
    // Sticky regex + lookahead: the hex run cannot backtrack, so each line is scanned once (linear).
    const sizeLine = /\s*([0-9a-fA-F]+)(?![0-9a-fA-F])[^\n]*\n/y;
    let decoded = '';
    let pos = 0;
    for (;;) {
      sizeLine.lastIndex = pos;
      const m = sizeLine.exec(body);
      if (!m) break;
      const size = parseInt(m[1], 16);
      if (size === 0) break;
      const dataStart = sizeLine.lastIndex;
      decoded += body.substr(dataStart, size);
      pos = dataStart + size;
      if (body.startsWith('\r\n', pos)) pos += 2;
      else if (body[pos] === '\n') pos += 1;
    }
    body = decoded;
  }
  
  if (url.startsWith('/')) {
    if (host) {
      url = `http://${host}${url}`;
    } else {
      url = `http://localhost${url}`;
    }
  }

  return {
    method,
    url,
    headers,
    body: { mode: body.trim() ? 'raw' : 'none', raw: body },
  };
}
