import { originsFreedByEdit, originsOf, originsUnclaimed, revocableOrigins } from './connection-origins';
import { Connection, WebDavConnection } from '../service/dto/connection';
import { S3Connection, ConnectionTypeEnum } from '../service/dto/S3Connection';

const webdav = (connectionId: string, baseUrl: string): WebDavConnection => ({
    connectionId, connectionName: connectionId, connector: 'webdav', baseUrl,
    username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
} as WebDavConnection);

const local = (connectionId: string, serviceEndpoint: string): S3Connection => ({
    connectionId, connectionName: connectionId, serviceEndpoint,
    type: ConnectionTypeEnum.local,
} as S3Connection);

const cloud = (connectionId: string): S3Connection => ({
    connectionId, connectionName: connectionId, type: ConnectionTypeEnum.cloud,
} as S3Connection);

describe('originsOf', () => {

    it('reads a WebDAV connection off its base address', () => {
        expect(originsOf(webdav('a', 'https://cloud.example.com/remote.php/dav/files/alice/')))
            .toEqual(['https://cloud.example.com/*']);
    });

    // Not connectionToOrigins' job: it takes an S3Connection and reads serviceEndpoint,
    // which a WebDAV record does not have, so it would answer with AWS's own pattern.
    it('does not fall through to the AWS pattern for a WebDAV record', () => {
        expect(originsOf(webdav('a', 'https://cloud.example.com/')))
            .not.toContain('https://*.amazonaws.com/*');
    });

    it('still reads an S3 connection off its endpoint', () => {
        expect(originsOf(local('b', 'https://minio.example.com')))
            .toContain('https://minio.example.com/*');
    });
});

/**
 * What may be taken back when a connection is deleted.
 *
 * Two ways to get this wrong, and they fail in opposite directions. Revoking every
 * origin the deleted connection used breaks a sibling pointed at the same server —
 * one Nextcloud host commonly carries a personal and a shared connection. Revoking
 * nothing is the defect this guards: a server the user disconnected stays
 * granted forever, and the list only ever grows.
 */
describe('revocableOrigins', () => {

    it('gives back the origin when nothing else is using it', () => {
        const deleted = webdav('a', 'https://cloud.example.com/');

        expect(revocableOrigins(deleted, [])).toEqual(['https://cloud.example.com/*']);
    });

    it('keeps an origin a surviving connection still needs', () => {
        const deleted = webdav('a', 'https://cloud.example.com/remote.php/dav/files/alice/');
        const kept = webdav('b', 'https://cloud.example.com/remote.php/dav/files/team/');

        expect(revocableOrigins(deleted, [kept])).toEqual([]);
    });

    it('compares across connectors, not just within one', () => {
        const deleted = webdav('a', 'https://files.example.com/');
        const kept = local('b', 'https://files.example.com');

        expect(revocableOrigins(deleted, [kept])).toEqual([]);
    });

    // An S3 endpoint yields the host pattern AND its virtual-host `*.host` variant, since
    // a bucket can be addressed either way — so this asserts the set it keeps, not a count.
    it('gives back only the origins that are genuinely unused', () => {
        const deleted = local('a', 'https://minio.example.com');
        const kept = webdav('b', 'https://cloud.example.com/');

        const given = revocableOrigins(deleted, [kept]);

        expect(given).toEqual(originsOf(deleted));
        expect(given).toContain('https://minio.example.com/*');
        expect(given).not.toContain('https://cloud.example.com/*');
    });

    /**
     * A cloud connection's origin is the Stream Vessel backend, which is a REQUIRED
     * permission rather than an optional one — chrome.permissions.remove cannot take it
     * away, and wanting to would mean signing the user out of their own account.
     */
    it('never offers the account backend, whichever side it appears on', () => {
        expect(revocableOrigins(cloud('a'), [])).toEqual([]);
    });

    it('ignores a connection it cannot read an origin from', () => {
        const deleted = webdav('a', 'not a url');

        expect(revocableOrigins(deleted, [])).toEqual([]);
    });

    it('does not count the deleted connection as its own survivor', () => {
        const deleted = webdav('a', 'https://cloud.example.com/');

        expect(revocableOrigins(deleted, [deleted as Connection])).toEqual(['https://cloud.example.com/*']);
    });
});

/**
 * Chrome grants by SUBSUMPTION, not by string.
 *
 * `permissions.contains(['https://cloud.example.com/*'])` answers true when
 * `https://*.example.com/*` is granted, so PackagedOriginAccessService short-circuits and
 * a connection covered by a broader grant never acquires one of its own. `remove()`, by
 * contrast, subtracts exactly the patterns it is handed. Set arithmetic on strings cannot
 * see that relationship, so it would hand back a wildcard a survivor is living under.
 */
describe('revocableOrigins across overlapping match patterns', () => {

    const local = (connectionId: string, serviceEndpoint: string): S3Connection => ({
        connectionId, connectionName: connectionId, serviceEndpoint,
        type: ConnectionTypeEnum.local,
    } as S3Connection);

    const dav = (connectionId: string, baseUrl: string) => ({
        connectionId, connectionName: connectionId, connector: 'webdav', baseUrl,
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    }) as unknown as Connection;

    /**
     * The failure this exists for. An S3 endpoint at example.com holds BOTH
     * `https://example.com/*` and `https://*.example.com/*`. A WebDAV connection at
     * cloud.example.com was never granted separately because the wildcard already
     * covered it. Deleting the S3 one used to hand both patterns back, and the WebDAV
     * connection lost host access without anybody touching it.
     */
    it('keeps a wildcard a surviving connection is living under', () => {
        const given = revocableOrigins(local('a', 'https://example.com'), [dav('b', 'https://cloud.example.com/')]);

        expect(given).not.toContain('https://*.example.com/*');
    });

    // The exact host pattern is still free: nothing else is at example.com itself.
    it('still gives back the patterns nothing is living under', () => {
        const given = revocableOrigins(local('a', 'https://example.com'), [dav('b', 'https://cloud.example.com/')]);

        expect(given).toContain('https://example.com/*');
    });

    it('keeps an exact pattern a survivor needs exactly', () => {
        const given = revocableOrigins(dav('a', 'https://cloud.example.com/'), [dav('b', 'https://cloud.example.com/other')]);

        expect(given).toEqual([]);
    });

    // A different domain that merely ends in the same letters is not covered.
    it('does not treat a lookalike domain as covered', () => {
        const given = revocableOrigins(local('a', 'https://example.com'), [dav('b', 'https://notexample.com/')]);

        expect(given).toContain('https://*.example.com/*');
    });

    it('does not let a wildcard cover a different scheme', () => {
        const given = revocableOrigins(local('a', 'https://example.com'), [dav('b', 'http://cloud.example.com/')]);

        expect(given).toContain('https://*.example.com/*');
    });
});

/**
 * Editing an address is the other way a host stops being needed: `test()` grants the new
 * host before any save, so the old one has to be given back or the granted list only grows.
 */
describe('originsFreedByEdit', () => {

    const dav = (connectionId: string, baseUrl: string) => ({
        connectionId, connectionName: connectionId, connector: 'webdav', baseUrl,
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    }) as unknown as Connection;

    it('gives back the old server once the address names a new one', () => {
        const before = dav('a', 'https://old.example.com/');
        const after = dav('a', 'https://new.example.com/');

        expect(originsFreedByEdit(before, [after])).toEqual(['https://old.example.com/*']);
    });

    /**
     * The edited connection counts as a survivor here — unlike a deletion, where it is
     * filtered out by id. Without that, editing only the display name would revoke the
     * host the connection is still pointed at.
     */
    it('frees nothing when the address did not change', () => {
        const before = dav('a', 'https://cloud.example.com/');
        const renamed = { ...dav('a', 'https://cloud.example.com/'), connectionName: 'New name' };

        expect(originsFreedByEdit(before, [renamed])).toEqual([]);
    });

    it('frees nothing when only the path changed', () => {
        const before = dav('a', 'https://cloud.example.com/dav/alice');
        const after = dav('a', 'https://cloud.example.com/dav/team');

        expect(originsFreedByEdit(before, [after])).toEqual([]);
    });

    it('keeps the old server when another connection still points at it', () => {
        const before = dav('a', 'https://old.example.com/');
        const after = dav('a', 'https://new.example.com/');
        const sibling = dav('b', 'https://old.example.com/other');

        expect(originsFreedByEdit(before, [after, sibling])).toEqual([]);
    });
});

// A dialog closed without saving: its Test granted the host, and nothing was written.
describe('originsUnclaimed', () => {

    const dav = (connectionId: string, baseUrl: string) => ({
        connectionId, connectionName: connectionId, connector: 'webdav', baseUrl,
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    }) as unknown as Connection;

    it('gives back a host no connection uses', () => {
        expect(originsUnclaimed(['https://abandoned.example.com/*'], [dav('a', 'https://cloud.example.com/')]))
            .toEqual(['https://abandoned.example.com/*']);
    });
});
