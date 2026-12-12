// The process one script runs in (see sandbox.ts). It gets the sandbox bundle and the messages over IPC.
'use strict';
const vm = require('node:vm');

let context;
const send = (message) => {
  try { process.send(message); } catch (e) { process.send({ type: 'error', error: `The script result could not be read: ${e.message}` }); }
};
// As in a browser worker: an unhandled rejection is not fatal, an uncaught error ends the script.
process.on('unhandledRejection', () => {});
process.on('uncaughtException', (e) => send({ type: 'error', error: String((e && e.message) || e) }));
process.on('disconnect', () => process.exit(0));

process.on('message', (message) => {
  if (message.type === 'load') {
    // What a browser worker has and a bare vm context lacks.
    // setImmediate/queueMicrotask: axios picks them at load (without them it needs addEventListener); Response: the scripts' fetch.
    context = vm.createContext({ postMessage: send, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, queueMicrotask, Event, EventTarget, TextEncoder, TextDecoder, URL, URLSearchParams, atob, btoa, Response, crypto: globalThis.crypto });
    vm.runInContext('var self = globalThis;', context);
    vm.runInContext(message.code, context, { filename: 'sandbox-worker.js' });
    return;
  }
  // Parsed inside the context, so the script only holds objects of its own realm.
  context.__message = JSON.stringify(message);
  vm.runInContext('self.onmessage({ data: JSON.parse(__message) })', context);
});
