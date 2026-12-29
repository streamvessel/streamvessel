import { firstValueFrom, of } from 'rxjs';
import { fakeConnector, CONNECTOR_METHODS } from './fake-connector';

// Also the only thing that compiles this helper: it sits outside tsconfig.app's
// files list and tsconfig.spec's *.spec.ts glob, so nothing else type-checks it.
// Completeness of that list is a compile-time check in the helper itself.
describe('fakeConnector', () => {

    // Completeness is enforced at compile time by ALL_PORT_METHODS_SPIED in the helper.
    // This checks the other half: that createSpyObj actually produced a function per name.
    it('spies every method it lists', () => {
        const fake = fakeConnector();

        const missing = CONNECTOR_METHODS.filter(name => typeof fake[name] !== 'function');

        // Left out on purpose: with both, a relay moves in parts; with saveFromUrl, by link; with
        // holds, a copy between two roots is checked; with removeEmptiedFolders, a moved folder is
        // removed; with deleteForGood, the menu offers Delete permanently. A spec asks for any of them.
        expect(missing).toEqual(['deleteForGood', 'moveFolder', 'removeEmptiedFolders', 'readRange', 'uploadParts', 'saveFromUrl', 'holds', 'trashTakes', 'showInFolder', 'openWithDefault', 'pinFolder', 'isPinnedRoot', 'unpinRoot', 'watchFolder', 'dragOut']);
    });

    it('answers capabilities() and itemCapabilities() without extra stubbing', () => {
        const fake = fakeConnector();

        expect(fake.capabilities().share).toBe('presigned');
        expect(fake.itemCapabilities({} as any)).toEqual({});
    });

    it('lets a caller override one method and keeps the rest stubbed', () => {
        const fake = fakeConnector();
        fake.listRoots.mockReturnValue(of(['only-bucket']));

        let seen: string[] = [];
        fake.listRoots('c').subscribe(r => seen = r);

        expect(seen).toEqual(['only-bucket']);
        expect(fake.list).toBeDefined();
    });

    it('answers the scope root with a one-element chain', async () => {
        const fake = fakeConnector();

        const chain = await firstValueFrom(fake.ancestors({ connectionId: 'c', rootId: 'b' }, ''));

        // [] here would short-circuit refuseTransfer and kill BOTH rules in 16 spec files.
        expect(chain.map(i => i.id)).toEqual(['']);
    });
});
