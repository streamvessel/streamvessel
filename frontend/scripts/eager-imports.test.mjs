// The edition modules (src/app/editions.ts) are in the initial bundle, and SvModule is loaded later.
// A static import that reaches src/app/sv/ from an edition, however indirect, pulls that code into
// the first load while the build, the lint and the unit tests stay green. A page comes in through
// `import()` instead, as in src/app/ee/ee.module.ts. The shell itself reaches a few files under sv/;
// an edition may use those, and may add no other.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { staticImports } from './static-imports.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/app');
const EDITIONS = path.join(APP, 'editions.ts');

/** Every file loaded with `entry`, each with the import chain that reaches it first. */
function loadedWith(entry, leaveOut) {
    const chains = new Map([[entry, name(entry)]]);
    for (const [file, chain] of chains) {
        for (const next of staticImports(file)) {
            if (next !== leaveOut && !chains.has(next)) {
                chains.set(next, `${chain} -> ${name(next)}`);
            }
        }
    }
    return chains;
}

function name(file) {
    return path.relative(APP, file).replaceAll('\\', '/');
}

test('an edition adds nothing from sv/ to the first load', { skip: !existsSync(path.join(APP, 'ee')) }, () => {
    const shell = loadedWith(path.join(APP, 'app.module.ts'), EDITIONS);
    const editions = loadedWith(EDITIONS);

    // Without these two the check below would pass on a walk that went nowhere.
    assert.ok(editions.has(path.join(APP, 'ee/ee.module.ts')));
    assert.ok(shell.has(path.join(APP, 'service/auth.service.ts')));
    assert.deepEqual([...editions].filter(([file]) => name(file).startsWith('sv/') && !shell.has(file))
        .map(([, chain]) => chain), []);
});

test('the shell does not load the explorer first, so the check above can fail', () => {
    const shell = loadedWith(path.join(APP, 'app.module.ts'), EDITIONS);

    assert.ok(!shell.has(path.join(APP, 'sv/storage-manager/service/folder-opener.service.ts')));
    assert.ok(!shell.has(path.join(APP, 'sv/sv.module.ts')));
});
