import { ACTION_CAPABILITIES, NO_CAPABILITIES, ConnectorCapabilities, effectiveCapabilities, } from './capabilities';

describe('effectiveCapabilities', () => {

    const connector: ConnectorCapabilities = {
        view: true, editText: true, copy: true, move: true,
        delete: true, download: true, properties: true,
        rename: false, trash: false, export: false, addRoot: false, restore: false, history: false,
        share: 'presigned', search: 'client-walk', write: true, editProperties: true, emptyFoldersVanish: true,
        stopFolderDelete: false,
    };

    it('passes connector values through when the item overrides nothing', () => {
        const caps = effectiveCapabilities(connector, {});

        expect(caps.download).toBe(true);
        expect(caps.trash).toBe(false);
    });

    it('lets an item withdraw a capability the connector offers', () => {
        const caps = effectiveCapabilities(connector, { download: false });

        expect(caps.download).toBe(false);
    });

    // Narrowing only. Without this an item could advertise an action the connector
    // cannot perform, which is the failure the whole model exists to prevent.
    it('does NOT let an item re-enable what the connector disclaimed', () => {
        const caps = effectiveCapabilities(connector, { trash: true });

        expect(caps.trash).toBe(false);
    });

    // Folding over every key instead of ACTION_CAPABILITIES coerces 'presigned' && true
    // to boolean true, destroying the variant every consumer of share/search reads.
    it('carries share and search across as their variants, not booleans', () => {
        const caps = effectiveCapabilities(connector, {});

        expect(caps.share).toBe('presigned');
        expect(caps.search).toBe('client-walk');
    });

    it('lets an item withdraw sharing, and only withdraw it', () => {
        expect(effectiveCapabilities(connector, { share: false }).share).toBe('none');
        expect(effectiveCapabilities({ ...connector, share: 'none' }, {}).share).toBe('none');
    });

    it('covers every action key in the fold', () => {
        const caps = effectiveCapabilities(connector, {});

        for (const key of ACTION_CAPABILITIES) {
            expect(typeof caps[key], key).toBe('boolean');
        }
    });

    it('NO_CAPABILITIES permits nothing', () => {
        for (const key of ACTION_CAPABILITIES) {
            expect(NO_CAPABILITIES[key], key).toBe(false);
        }
        expect(NO_CAPABILITIES.share).toBe('none');
        expect(NO_CAPABILITIES.search).toBe('none');
    });
});
