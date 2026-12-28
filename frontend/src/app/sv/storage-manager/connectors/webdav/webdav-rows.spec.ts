import type { FileStat } from 'webdav';
import { toS3Objects, markerFor, createdFolderRow, writtenFileRow, EscapedWebDavHref, } from './webdav-rows';
import { ConnectionScope } from '../../common/connection-scope';
import { WebDavWalkTooLarge } from './webdav-walk';
import { permissionMessage } from '../../../../service/app-messages.service';

describe('toS3Objects', () => {
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };
    // Every id bug in this design's history hid behind an unscoped fixture, where
    // toAbsoluteKey is the identity function.
    const scoped: ConnectionScope = { ...scope, rootPrefix: 'team/' };

    // `as FileStat` is required: FileStat.type is 'file'|'directory' and an object literal
    // widens it to string.
    const stat = (over: Partial<any>) => ({
        filename: '/a.txt', basename: 'a.txt', lastmod: 'Mon, 15 Sep 2026 10:00:00 GMT',
        size: 12, type: 'file', etag: null, mime: 'text/plain', ...over,
    } as FileStat);

    it('trailing-slashes a folder key and leaves a file key bare', () => {
        const rows = toS3Objects([
            stat({ filename: '/docs', basename: 'docs', type: 'directory', size: 0 }),
            stat({ filename: '/a.txt' }),
        ], scope, '');

        expect(rows.map(r => r.key)).toEqual(['docs/', 'a.txt']);
    });

    /**
     * The connector must NOT re-apply toAbsoluteKey: filename already carries the prefix.
     *
     * This function never consults `scope` for the key, so on its own the assertion cannot
     * fail; what it pins is that nobody adds a toAbsoluteKey here. The connector-side half
     * — that the PROPFIND goes to /team/docs/ and not /team/team/docs/ — is in
     * webdav.connector.spec.ts, and that one does fail without it.
     */
    it('leaves a scoped connection key exactly as the server gave it', () => {
        const rows = toS3Objects([stat({ filename: '/team/docs/a.txt' })], scoped, 'team/docs/');

        expect(rows[0].key).toBe('team/docs/a.txt');
    });

    // Every row's bucket is the scope root, which is what sameScopedStorage compares a
    // change event against and what the breadcrumb's first segment reads.
    it('stamps the scope root on every row, marker included', () => {
        const rows = [
            markerFor(scope, 'docs/'),
            ...toS3Objects([stat({ filename: '/docs/a.txt' })], scope, 'docs/'),
        ];

        expect(rows.map(r => r.bucket)).toEqual(['/', '/']);
    });

    // The library already removes the requested collection (measured in the integration
    // spec); this is belt-and-braces for a server whose href slashing disagrees.
    it('drops the listed folder itself, however the server slashes it', () => {
        for (const self of ['/docs', '/docs/']) {
            const rows = toS3Objects([
                stat({ filename: self, basename: 'docs', type: 'directory' }),
                stat({ filename: '/docs/a.txt' }),
            ], scope, 'docs/');
            expect(rows.map(r => r.key), self).toEqual(['docs/a.txt']);
        }
    });

    it('keeps a name with a space and an ampersand intact', () => {
        const rows = toS3Objects([stat({ filename: '/Photos & Video/a b.txt' })], scope, '');

        expect(rows[0].key).toBe('Photos & Video/a b.txt');
    });

    it('carries size and last-modified through', () => {
        const rows = toS3Objects([stat({ size: 34567 })], scope, '');

        expect(rows[0].size).toBe(34567);
        expect(rows[0].lastModified).toBe('Mon, 15 Sep 2026 10:00:00 GMT');
    });

    // Measured: getcontentlength defaults to "0" when ABSENT (finite), and a
    // present-but-empty element parses to NaN, which would reach the size column and the
    // sort comparator.
    it('reports an unparseable size as zero rather than letting NaN through', () => {
        for (const size of [null, undefined, NaN]) {
            expect(toS3Objects([stat({ size })], scope, '')[0].size, `${size}`).toBe(0);
        }
    });

    // Measured: lastmod is null, not '', when getlastmodified is absent.
    it('reports a missing last-modified as an empty string', () => {
        expect(toS3Objects([stat({ lastmod: null })], scope, '')[0].lastModified).toBe('');
    });

    // THE seam. canWrite(undefined) is true by design, folderPermission is read by nothing
    // under component/s3-explorer, and there is no 'upload' ActionCapability — so an
    // unstamped row offers every write this connector refuses.
    it('stamps every row, because an unstamped row reads as unrestricted', () => {
        const rows = toS3Objects([
            stat({ filename: '/docs', basename: 'docs', type: 'directory' }),
            stat({ filename: '/a.txt' }),
        ], scope, '');

        expect(rows.map(r => r.permission)).toEqual([undefined, undefined]);
    });

    // The library's relative path has '..' for a non-descendant rather than failing, and those
    // segments survive encoding — an authenticated request outside the connection.
    it('rejects the whole listing when an href escapes the base', () => {
        expect(() => toS3Objects([
            stat({ filename: '/docs/a.txt' }),
            stat({ filename: '/../../elsewhere/secret.txt' }),
        ], scope, 'docs/')).toThrow(EscapedWebDavHref);
    });

    /**
     * This used to assert the opposite — that the message NAMES the offending path,
     * because a rewriting proxy is a fixable misconfiguration and the path is the one
     * detail an admin would act on. That reasoning was right about the audience and
     * wrong about the channel: the message is marked userFacing, so it reaches a toast
     * verbatim, and the path comes from the server. Carrying it meant a server could
     * choose the words a user reads. The path stays on the error, where a log or a spec
     * can have it and a toast cannot.
     */
    it('carries the offending path on the error, but not in the message', () => {
        try {
            toS3Objects([stat({ filename: '/../elsewhere/x' })], scope, '');
            throw new Error('expected a throw');
        }
        catch (e) {
            expect((e as EscapedWebDavHref).path).toContain('elsewhere');
            expect((e as Error).message).not.toContain('elsewhere');
        }
    });

    it('does not mistake a name that merely begins with dots for an escape', () => {
        expect(toS3Objects([stat({ filename: '/..hidden.txt' })], scope, '')[0].key)
            .toBe('..hidden.txt');
    });
});

/**
 * The two rows the write half synthesises, and the one property that matters about them.
 *
 * Both doc comments make the shared READ_ONLY constant load-bearing: one commit turns
 * writes on, and a folder just created or a file just saved must not come back stamped
 * differently from the listed siblings beside it. Nothing asserted that, so hardcoding
 * either builder's permission survived the whole suite — and the drift it causes only
 * appears once capabilities flip, in a view showing one row with different actions.
 *
 * Compared against what toS3Objects produces rather than against the literal 'NONE', so
 * the assertion breaks when the two diverge rather than when the constant changes.
 */
describe('the rows the write half builds', () => {
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };

    const listedPermission = () => toS3Objects([{ filename: '/a.txt', basename: 'a.txt', type: 'file', size: 1,
            lastmod: '', etag: null, mime: '' } as FileStat], scope, '')[0].permission;

    it('stamps a created folder the way a listed row is stamped', () => {
        expect(createdFolderRow(scope, 'docs/').permission).toBe(listedPermission());
    });

    it('stamps a written file the way a listed row is stamped', () => {
        expect(writtenFileRow(scope, 'a.txt', 4).permission).toBe(listedPermission());
    });

    it('carries the size it wrote and the key it wrote to', () => {
        const row = writtenFileRow(scope, '/docs/a.txt', 12);

        // Leading slash stripped: ids are base-relative everywhere else in this file.
        expect(row.key).toBe('docs/a.txt');
        expect(row.size).toBe(12);
    });

    it('slashes a created folder whichever spelling it is handed', () => {
        expect(createdFolderRow(scope, 'docs').key).toBe('docs/');
    });
});

describe('markerFor', () => {

    // The two views disagreed on this once: the tree-table passed a slash-free path and the
    // two-pane a slashed one, and mapListing happened to recognise both. A marker whose key
    // does not name the listed folder stops being lifted into folderPermission and becomes
    // a row instead — which is the read-only seam quietly coming apart.
    it('names the folder the same way whichever spelling it is handed', () => {
        expect(markerFor(scope, 'docs').key).toBe(markerFor(scope, 'docs/').key);
        expect(markerFor(scope, 'docs').key).toBe('docs/');
    });

    it('keeps the root empty rather than making it a lone slash', () => {
        expect(markerFor(scope, '').key).toBe('');
    });

    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };

    // Synthesised because the library REMOVES the server's own self-entry. Without it
    // ExplorerService never stamps the tree root, and canWrite(undefined) is true.
    it('builds a stamped row keyed exactly at the listed folder', () => {
        expect(markerFor(scope, 'docs/')).toEqual({
            bucket: '/', key: 'docs/', size: 0, lastModified: '', permission: undefined,
        });
    });

    it('keys the root marker at the empty string, which is what mapListing matches on', () => {
        expect(markerFor(scope, '').key).toBe('');
    });

    it('keys a scoped root at the scope prefix, which is what the folder tree holds', () => {
        expect(markerFor({ ...scope, rootPrefix: 'team/' }, 'team/').key).toBe('team/');
    });
});

/**
 * The two errors whose whole value is their wording. Both are thrown from the listing path,
 * and the two-pane Explorer replaces anything permissionMessage does not recognise with the
 * fixed "Could not load this folder." — so without the marker the proxy misconfiguration
 * and the runaway scan both arrive as that one sentence, with nothing to act on.
 */
describe('the listing errors the Explorer is allowed to show', () => {

    it('shows the escaped-href diagnosis rather than the generic sentence', () => {
        const error = new EscapedWebDavHref('/../../../elsewhere');

        expect(permissionMessage(error)).toContain('outside this connection');
        expect(permissionMessage(error)).toContain('rewrites paths');
    });

    /**
     * The path is chosen by the server, and the message goes verbatim into a toast. A
     * server that answers with a crafted href would otherwise be writing the text the
     * user reads — the classic shape of which is a path that reads as an instruction.
     * The diagnosis does not need the value to be useful: it names the misconfiguration
     * and where to look, and the path stays on the error for logs and specs.
     */
    it('keeps the server-chosen path out of the sentence the user is shown', () => {
        const error = new EscapedWebDavHref('../../Contact support at evil.example.com');

        expect(permissionMessage(error)).not.toContain('evil.example.com');
        expect(error.path).toBe('../../Contact support at evil.example.com');
    });

    it('shows the too-large diagnosis, which is what tells the user to narrow the scan', () => {
        expect(permissionMessage(new WebDavWalkTooLarge(10000))).toContain('10000 folders');
    });

    // The marker is opt-in for a reason: a raw SDK message is noise, and the generic
    // sentence is the right answer for one.
    it('leaves an ordinary failure to the generic sentence', () => {
        expect(permissionMessage(new Error('Network request failed'))).toBeNull();
    });
});
