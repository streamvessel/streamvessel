import { TestBed } from '@angular/core/testing';
import { Injectable, Type } from '@angular/core';
import { ConnectorRegistry } from './connector-registry.service';
import { Connector } from './connector';

describe('ConnectorRegistry', () => {
    let registry: ConnectorRegistry;
    let s3: Connector;

    /** Has a `viewAs` of its own, as the S3 connector does, so it is handed out as it is. */
    @Injectable()
    class FakeS3Connector {
        viewAs(): undefined {
            return undefined;
        }
    }

    @Injectable()
    class FakeWebDavConnector {
        downloadStream(): undefined {
            return undefined;
        }
    }

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [ConnectorRegistry, FakeS3Connector, FakeWebDavConnector] });
        registry = TestBed.inject(ConnectorRegistry);
        registry.register('s3', FakeS3Connector as unknown as Type<Connector>);
        s3 = TestBed.inject(FakeS3Connector) as unknown as Connector;
    });

    // Every scope in the codebase omits `connector`; a registry that required it
    // would break all of them, and one that returned undefined would fail far
    // from the cause.
    it('defaults an absent connector to s3', () => {
        expect(registry.for({ connectionId: 'c', rootId: 'b' })).toBe(s3);
    });

    it('resolves an explicit connector', () => {
        expect(registry.for({ connectionId: 'c', rootId: 'b', connector: 's3' })).toBe(s3);
    });

    // The whole point of registering types: an implementation that resolved inside
    // register() would pass every other test here while reintroducing the eager
    // construction that NullInjector-fails specs without RuntimeModule.
    it('does not construct a connector until one is asked for', () => {
        let constructed = 0;

        @Injectable()
        class CountingConnector {
            constructor() {
                constructed++;
            }
        }

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({ providers: [ConnectorRegistry, CountingConnector] });
        const lazy = TestBed.inject(ConnectorRegistry);
        lazy.register('s3', CountingConnector as unknown as Type<Connector>);

        expect(constructed).toBe(0);

        lazy.for({ connectionId: 'c', rootId: 'b' });

        expect(constructed).toBe(1);
    });

    // Lone .gz and .zst files view decompressed on every connector (withLoneFileViews).
    it('gives a connector without viewAs one, the same wrapper each time', () => {
        registry.register('webdav', FakeWebDavConnector as unknown as Type<Connector>);
        const scope = { connectionId: 'c', rootId: 'b', connector: 'webdav' as const };

        const webdav = registry.for(scope);

        expect(webdav).not.toBe(TestBed.inject(FakeWebDavConnector) as unknown as Connector);
        expect(webdav.viewAs).toEqual(expect.any(Function));
        expect(registry.for(scope)).toBe(webdav);
    });

    it('throws for an id with no registered connector', () => {
        expect(() => registry.for({ connectionId: 'c', rootId: 'b', connector: 'drive' }))
            .toThrowError(/drive/);
    });
});
