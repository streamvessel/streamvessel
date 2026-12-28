import { Type } from '@angular/core';

import { RuntimeModule as WebRuntimeModule } from './runtime.module.web';
import { RuntimeModule as ExtensionRuntimeModule } from './runtime.module.extension';
import { RuntimeModule as DesktopRuntimeModule } from './runtime.module.desktop';

/**
 * runtime.module.{web,extension,desktop}.spec.ts already assert, per peer, that
 * each seam resolves to the right concrete — but only for the six seams they
 * name. A SEVENTH slips past all three: add an abstract, bind it in the peer you
 * happen to be building, and they stay green because none of them mentions it.
 * fileReplacements then compile the unbound peers into their own targets.
 *
 * Both silent ways that goes wrong are checked here, against the peers
 * themselves rather than a list — a hand-kept inventory would need the same edit
 * the peers just missed:
 *
 *   - a seam missing from a peer      -> the token sets stop matching
 *   - a seam bound to another target's concrete (the copy-paste error, and the
 *     one that still *runs*: desktop silently storing to web localStorage
 *     instead of DPAPI) -> the concrete no longer carries the target's prefix
 *
 * A concrete that cannot be constructed is deliberately not covered: that fails
 * loudly the first time its target runs, where these two fail quietly.
 */
const PEERS: {
    target: string;
    prefix: string;
    module: Type<unknown>;
}[] = [
    { target: 'web', prefix: 'Web', module: WebRuntimeModule },
    { target: 'extension', prefix: 'Extension', module: ExtensionRuntimeModule },
    { target: 'desktop', prefix: 'Desktop', module: DesktopRuntimeModule },
];

/** esbuild renames some classes to `_a`; the identity test covers those. */
const BUNDLER_NAME = /^_[a-z]\d*$/;

function providersOf(module: Type<unknown>): any[] {
    return (module as any).ɵinj?.providers ?? [];
}

function seamNames(module: Type<unknown>): string[] {
    return providersOf(module)
        .map(provider => provider?.provide?.name)
        .filter((name: unknown): name is string => typeof name === 'string')
        .sort();
}

describe('RuntimeModule peers', () => {

    // Reading ɵinj is reaching into Angular's compiled output, so guard the
    // mechanism: without this, a changed internal shape yields empty arrays and
    // every assertion below passes by comparing nothing to nothing.
    it('can read the peers provider metadata', () => {
        expect(seamNames(WebRuntimeModule).length).toBeGreaterThan(0);
    });

    it('binds the same seams in every peer', () => {
        const web = seamNames(WebRuntimeModule);

        expect(seamNames(ExtensionRuntimeModule)).toEqual(web);
        expect(seamNames(DesktopRuntimeModule)).toEqual(web);
    });

    PEERS.forEach(({ target, prefix, module }) => {
        it(`binds ${target} seams to ${prefix}* concretes`, () => {
            const foreign = providersOf(module)
                .filter(provider => !BUNDLER_NAME.test(provider?.useClass?.name ?? '')
                && !provider?.useClass?.name?.startsWith(prefix))
                .map(provider => `${provider?.provide?.name} -> ${provider?.useClass?.name}`);

            expect(foreign).toEqual([]);
        });
    });

    // A concrete belongs to one target.
    it('binds no concrete in two peers', () => {
        const owners = new Map<unknown, string>();
        const shared: string[] = [];
        for (const { target, module } of PEERS) {
            for (const provider of providersOf(module)) {
                const concrete = provider?.useClass;
                if (!concrete)
                    continue;
                const owner = owners.get(concrete);
                if (owner)
                    shared.push(`${provider?.provide?.name}: ${owner} and ${target}`);
                owners.set(concrete, target);
            }
        }
        expect(shared).toEqual([]);
    });
});
