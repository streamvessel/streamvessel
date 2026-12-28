import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: [
            // The assistant's AG-UI client imports `uuid`, whose exports name `node`
            // before `browser`. The specs' bundler takes the Node build, which reads Node's crypto;
            // the app's build takes the browser one, as here.
            { find: /^uuid$/, replacement: fileURLToPath(new URL('./node_modules/uuid/dist/esm-browser/index.js', import.meta.url)) },
        ],
    },
    test: {
        restoreMocks: true,
        unstubGlobals: true,
        browser: { screenshotFailures: false },
    },
});
