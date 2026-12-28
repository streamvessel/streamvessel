// The AVI/WMV player for the desktop app's sandboxed frame, two files the frame loads from
// sv-viewer:
//
// - avbridge's <avbridge-player> and the two packages it imports by name, as one classic script.
//   The renderer itself imports the package through the app's own bundle; a sandboxed frame cannot
//   load those chunks, which import one another by relative path from file://.
// - libav.js's worker as a classic script, beside the module libav ships. A sandboxed sv-viewer:
//   frame starts no module worker from a blob: URL (Chromium refuses it as a cross-origin
//   redirect), and a classic one runs; libav names the classic file `.wasm.js` (its `noes6`).
//
// Usage: node scripts/bundle-frame-player.mjs <renderer output folder, e.g. dist/electron>
import { build, transform } from 'esbuild';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const out = process.argv[2];
if (!out) {
    console.error('usage: bundle-frame-player.mjs <renderer output folder>');
    process.exit(1);
}
const require = createRequire(import.meta.url);

await build({
    entryPoints: [require.resolve('avbridge/player')],
    outfile: path.join(out, 'assets', 'media-viewer', 'avbridge-player.js'),
    bundle: true,
    // A classic script: a module from sv-viewer: would be a CORS load into the frame's opaque origin.
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    // mediabunny is MPL-2.0: its notices stay with the code.
    legalComments: 'eof',
    logLevel: 'warning',
});

// The worker. import.meta.url becomes the file's own address on sv-viewer:, so the wasm beside it
// still resolves; the Node-only branch that imports node:module never runs in a browser.
// The copy the Angular build put there (angular.json's assets), beside which the classic one goes.
const libavDir = path.join(out, 'assets', 'libav', 'avbridge');
const workers = (await fs.readdir(libavDir)).filter(name => /^libav-[\d.]+-avbridge\.wasm\.mjs$/.test(name));
if (workers.length !== 1) {
    throw new Error(`expected one libav worker in ${libavDir}, found ${workers.join(', ') || 'none'}`);
}
const classic = workers[0].replace(/\.mjs$/, '.js');
const { code } = await transform(await fs.readFile(path.join(libavDir, workers[0]), 'utf8'), {
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: { 'import.meta.url': JSON.stringify(`sv-viewer://pdf/assets/libav/avbridge/${workers[0]}`) },
    logLevel: 'warning',
});
await fs.writeFile(path.join(libavDir, classic), code);
