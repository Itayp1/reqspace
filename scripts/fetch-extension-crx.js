#!/usr/bin/env node
// Downloads the official reqSpace Transport .crx from the Chrome Web Store into reqspace-transport.crx,
// so a server without internet can still offer it (/extension/reqspace-transport.crx). Runs at every build.
// A failed download only warns: the build goes on and the server fetches the file on first request instead.
const fs = require('fs');
const path = require('path');

const ID = 'lbhpofcchokchlobkkelghoehgdpcmhh';
const URL_ = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=131.0&acceptformat=crx3&x=id%3D${ID}%26uc`;
const out = path.resolve(__dirname, '..', 'reqspace-transport.crx');

fetch(URL_, { redirect: 'follow', signal: AbortSignal.timeout(30_000) })
  .then(async (res) => {
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok || buf.subarray(0, 4).toString('latin1') !== 'Cr24') throw new Error(`HTTP ${res.status}, not a .crx`);
    fs.writeFileSync(out, buf);
    console.log(`reqspace-transport.crx: ${buf.length} bytes from the Chrome Web Store`);
  })
  .catch((e) => console.warn(`warning: could not download the extension .crx (${e.message})`));
