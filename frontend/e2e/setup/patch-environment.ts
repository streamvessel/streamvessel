// Replaces the compiled `environment` object inside a built extension bundle so
// the e2e suite can run the published build with test values. See e2e/README.md
// § "Which extension build the suite uses".

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Anchored on `production` followed by `target`, because the module id and the
// minified const name change on every build. esbuild 0.28.2 (Angular 22) writes the
// strings as template literals, so a backtick quotes the target too. Only the extension
// bundle is patched, and a shape that stops matching throws rather than patching the
// wrong object.
const ANCHOR = /\{production:!(?:0|1),target:(["'`])(?:web|extension|desktop)\1,/;

function endOfObject(source: string, start: number): number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = start; i < source.length; i++) {
        const ch = source[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) return i;
    }
    throw new Error(`unterminated environment object at offset ${start}`);
}

export function findEnvironmentObjects(source: string): { start: number; end: number }[] {
    const anchor = new RegExp(ANCHOR, 'g');
    const found: { start: number; end: number }[] = [];

    for (let match = anchor.exec(source); match; match = anchor.exec(source)) {
        const end = endOfObject(source, match.index);
        found.push({ start: match.index, end });
        anchor.lastIndex = end + 1;
    }

    return found;
}

export function patchEnvironmentInBundle(
    files: ReadonlyMap<string, string>,
    environment: unknown,
): Map<string, string> {
    const hits = [...files].flatMap(([name, source]) =>
        findEnvironmentObjects(source).map(at => ({ name, source, ...at })));

    if (hits.length !== 1) {
        throw new Error(
            `Expected exactly one environment object in the extension bundle, found ${hits.length}. `
            + 'Refusing to run: an unpatched bundle carries the production GA4 credentials. '
            + 'The build output changed shape — update the anchor in e2e/setup/patch-environment.ts.',
        );
    }

    const [{ name, source, start, end }] = hits;
    return new Map([[name, source.slice(0, start) + JSON.stringify(environment) + source.slice(end + 1)]]);
}

export function patchEnvironmentInDir(dir: string, environment: unknown): void {
    const names = readdirSync(dir).filter(name => name.endsWith('.js'));
    const sources = new Map(names.map(name => [name, readFileSync(path.join(dir, name), 'utf8')]));
    for (const [name, source] of patchEnvironmentInBundle(sources, environment)) {
        writeFileSync(path.join(dir, name), source);
    }
}
