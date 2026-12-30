const { contextBridge, ipcRenderer, webUtils } = require('electron');

// The main process reads `filePath` from disk, so only this script may set it, from a File the user
// really picked: whatever the page itself put there is dropped, at every level, whatever the body claims to be.
function withFilePaths(payload, files) {
  const part = (p) => {
    const { filePath, ...rest } = p;
    return rest.fileIndex === undefined ? rest : { ...rest, filePath: webUtils.getPathForFile(files[rest.fileIndex]) };
  };
  const body = payload && payload.body;
  if (!body || typeof body !== 'object') return payload;
  if (body._isBinary && body._isFormData) throw new Error('Invalid request body');
  const clean = part(body);
  if (clean._isFormData || clean.items !== undefined) {
    if (!Array.isArray(clean.items)) throw new Error('Invalid request body');
    clean.items = clean.items.map(part);
  }
  return { ...payload, body: clean };
}

// The setup screen is the only renderer content that needs to talk to the main
// process. Exposing just this call lets the window run with contextIsolation
// on and nodeIntegration off, which matters because the app can be pointed at
// an arbitrary remote server URL.
contextBridge.exposeInMainWorld('reqspaceSetup', {
  choose: (choice) => ipcRenderer.send('setup-choice', choice),
  // Validates and health-checks the address in the main process; resolves { url } or { error }.
  checkServer: (kind, address) => ipcRenderer.invoke('reqspace:check-server', kind, address),
  hostedUrl: () => ipcRenderer.invoke('reqspace:hosted-url'),
  pickDbFolder: () => ipcRenderer.invoke('reqspace:pick-db-folder'),
  defaultDbDir: () => ipcRenderer.invoke('reqspace:default-db-dir'),
  retryStart: () => ipcRenderer.send('reqspace:retry-start'),
});

// Desktop HTTP transport (see electron/httpRequest.js). The renderer only gets
// these two calls; the actual request runs in the main process.
// Skipped only when the app is launched with --e2e-web-transport (automated UI tests, see main.js).
if (!process.argv.includes('--e2e-web-transport')) {
  contextBridge.exposeInMainWorld('electron', {
    sendRequest: (payload, requestId, files) => ipcRenderer.invoke('reqspace:send-request', withFilePaths(payload, files), requestId),
    hasFilePath: (file) => !!webUtils.getPathForFile(file),
    // { version, remote }: the desktop app's own version, and whether the client comes from a remote server.
    desktopInfo: () => ipcRenderer.invoke('reqspace:desktop-info'),
    abortRequest: (requestId) => ipcRenderer.send('reqspace:abort-request', requestId),
    // A body over the size cap stays in the main process: stream it to a file the user picks, or drop it.
    saveOversized: (id, suggestedName) => ipcRenderer.invoke('reqspace:oversized-save', id, suggestedName),
    discardOversized: (id) => ipcRenderer.send('reqspace:oversized-discard', id),
    certificatesChanged: () => ipcRenderer.send('reqspace:certificates-changed'),
    // Login screen escape hatch: restart in single-user offline mode.
    workOffline: () => ipcRenderer.send('reqspace:work-offline'),
    // Login screen "Change": back to the start screen, keeping the current choice selected.
    changeConnection: () => ipcRenderer.send('reqspace:change-connection'),
    // Live connections (Kafka, authenticated WebSocket); results are { ok, data | error }.
    connOpen: (id, kind, cfg) => ipcRenderer.invoke('reqspace:conn-open', id, kind, cfg),
    connClose: (id) => ipcRenderer.invoke('reqspace:conn-close', id),
    connSend: (id, payload) => ipcRenderer.invoke('reqspace:conn-send', id, payload),
    connCommit: (id, m) => ipcRenderer.invoke('reqspace:conn-commit', id, m), // refused; kept for older pages
    // This desktop build never joins a consumer group (older ones did, see ConnectionEditor's kafkaCfg).
    kafkaReadOnly: true,
    // connOpen('kafka-wait'): "send and wait for a message" (read only, no producer). The page starts a wait only with this.
    kafkaWait: true,
    kafkaList: (cfg) => ipcRenderer.invoke('reqspace:kafka-list', cfg),
    onConnEvent: (cb) => {
      const h = (_e, id, ev) => cb(id, ev);
      ipcRenderer.on('reqspace:conn-event', h);
      return () => ipcRenderer.removeListener('reqspace:conn-event', h);
    },
  });
}
