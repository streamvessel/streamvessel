// Files that load each other in a loop work or fail by which of them is loaded first: a component whose
// view queries name a class that is still undefined throws when it is drawn. The build and the full
// test run can load them in an order that works while one spec run alone fails. Break a loop with an
// `import()` where one file only opens the other, as in version-history.service.ts.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { staticImports } from './static-imports.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/app');

/** The groups of files that all reach each other (Tarjan's strongly connected components). */
function loops(graph) {
    const index = new Map();
    const low = new Map();
    const stack = [];
    const found = [];
    const visit = file => {
        index.set(file, index.size);
        low.set(file, index.get(file));
        stack.push(file);
        for (const next of graph.get(file) ?? []) {
            if (!index.has(next)) {
                visit(next);
                low.set(file, Math.min(low.get(file), low.get(next)));
            } else if (stack.includes(next)) {
                low.set(file, Math.min(low.get(file), index.get(next)));
            }
        }
        if (low.get(file) === index.get(file)) {
            const group = stack.splice(stack.indexOf(file));
            if (group.length > 1) {
                found.push(group.sort());
            }
        }
    };
    for (const file of graph.keys()) {
        if (!index.has(file)) {
            visit(file);
        }
    }
    return found.sort((a, b) => a[0].localeCompare(b[0]));
}

test('finds a loop, and only the files in it', () => {
    assert.deepEqual(loops(new Map([['a', ['b']], ['b', ['c']], ['c', ['b', 'd']], ['d', []]])), [['b', 'c']]);
});

test('no files of the app load each other in a loop', () => {
    const files = readdirSync(APP, { recursive: true })
        .filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts') && !file.endsWith('.d.ts'))
        .map(file => path.join(APP, file));
    const graph = new Map(files.map(file => [file, staticImports(file)]));

    assert.ok(files.length > 100);
    assert.deepEqual(loops(graph).map(group => group.map(file => path.relative(APP, file).replaceAll('\\', '/'))), []);
});
