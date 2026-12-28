import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { TreeNode } from 'primeng/api';
import type { FileStat } from 'webdav';
import { ExplorerService } from './explorer.service';
import { S3ObjectNode } from './s3-object-node';
import { S3StateService } from '../../service/s3-state.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { WebDavConnector } from '../../connectors/webdav/webdav.connector';
import { WebDavClientService } from '../../connectors/webdav/webdav-client.service';
import { ConnectionScope } from '../../common/connection-scope';
import { canWrite, permissionAt } from '../../common/access-level';
import { spyObj } from '../../../../../testing/spy-obj';

/**
 * The tree-table is the DEFAULT view, and this is the seam that carries a connection's
 * level into it.
 *
 * It was written when the connector stamped every row 'NONE' because it could not write at
 * all. The writes landed, the constant went, and the seam now carries `scope.permission` —
 * so what it proves has changed from "a read-only connector is read-only here" to "a
 * read-only CONNECTION is, and an ordinary one is not". Both halves are asserted, because
 * a seam that stamps everything would pass the first alone.
 *
 * An earlier version of this design stamped only `folderPermission` and shipped a seam that
 * did nothing, because `canWrite(undefined)` is `true` by deliberate design — so an
 * unstamped root offers Upload, New folder, Paste and a drop target on a connector that
 * refuses all four. The chain that closes it has four links and every one is load-bearing:
 * the connector synthesises a marker row for the listed folder (the library removes the
 * server's own), `mapListing` lifts that marker into `folderPermission` rather than
 * rendering it, `ExplorerService.applyListing` writes it onto the listed node, and
 * `mergeRow` copies each row's own level onto its node.
 *
 * Driven end to end through the REAL ExplorerService and the REAL connector, with only the
 * WebDAV client stubbed, because each of those links has at some point been the one that
 * broke — and because an earlier version of this spec drove `buildTree`, which listings
 * stopped reaching when the tree-table moved onto `listItems`. It lives here rather than
 * beside the connector because `.eslintrc.json` bans `primeng/*` under `connectors/` with
 * no exclusions, and a tree assertion needs TreeNode.
 */
describe('a WebDAV listing stamps the tree-table', () => {
    /** A share someone was given read access to: the level the rows must carry. */
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav', permission: 'READ' };
    /** A connection stored on this device, which nobody restricted. */
    const device: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };
    let service: ExplorerService;
    let client: MockedObject<any>;

    const at = (filename: string, isFolder: boolean) => ({
        filename, basename: filename.split('/').filter(Boolean).pop(),
        type: isFolder ? 'directory' : 'file',
        size: isFolder ? 0 : 12, lastmod: 'Mon, 15 Sep 2026 10:00:00 GMT', etag: null, mime: '',
    } as FileStat);

    const newRoot = (): TreeNode<S3ObjectNode> => ({ data: { id: '', name: '', folder: true }, children: [] });

    beforeEach(() => {
        client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        const clients = spyObj<WebDavClientService>('WebDavClientService', ['forConnection', 'forCredentials', 'connection', 'originsFor']);
        clients.forConnection.mockResolvedValue(client);
        const state = spyObj<S3StateService>('S3StateService', ['isPathExpanded']);
        state.isPathExpanded.mockReturnValue(false);
        TestBed.configureTestingModule({
            providers: [
                ExplorerService, WebDavConnector, ConnectorRegistry,
                { provide: WebDavClientService, useValue: clients },
                { provide: S3StateService, useValue: state },
            ],
        });
        TestBed.inject(ConnectorRegistry).register('webdav', WebDavConnector);
        service = TestBed.inject(ExplorerService);
    });

    /** What the tree-table actually does on a listing: loadFiles, not buildTree. */
    const load = (root: TreeNode<S3ObjectNode>, node?: TreeNode<S3ObjectNode>, from: ConnectionScope = scope) => firstValueFrom(service.loadFiles(from, root, node!));

    it('stamps the tree root from the marker row', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false)]);
        const root = newRoot();

        await load(root);

        expect(root.data.permission).toBe('READ');
    });

    // The gate the whole seam exists to close.
    it('refuses a write at the root the tree-table would otherwise offer', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/a.txt', false)]);
        const root = newRoot();

        await load(root);

        expect(canWrite(permissionAt(root.data.permission, undefined))).toBe(false);
    });

    /**
     * The control, and the reason the assertion above is worth writing: an unstamped root
     * PERMITS the write. Without this a reader cannot tell the guard from a tautology.
     */
    it('would permit that write on an unstamped root, which is the bug this guards', () => {
        expect(canWrite(permissionAt(newRoot().data.permission, undefined))).toBe(true);
    });

    it('stamps every folder node, not only the root', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true)]);
        const root = newRoot();

        await load(root);

        const docs = root.children!.find(c => c.data!.name === 'docs')!;
        expect(docs.data!.permission).toBe('READ');
        expect(canWrite(permissionAt(docs.data!.permission, undefined))).toBe(false);
    });

    it('stamps a file row, which is what the item menu reads', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/a.txt', false)]);
        const root = newRoot();

        await load(root);

        expect(root.children!.find(c => c.data!.name === 'a.txt')!.data!.permission).toBe('READ');
    });

    /**
     * The other half, and the one the capability flip turned on: a connection nobody
     * restricted leaves its rows unstamped, which canWrite reads as writable — the same
     * shape S3's local rows have. A seam that stamped unconditionally would pass every
     * assertion above and still refuse every write on an ordinary connection.
     */
    it('leaves an unrestricted connection unstamped, so the tree-table offers its writes', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true), at('/a.txt', false)]);
        const root = newRoot();

        await load(root, undefined, device);

        expect(root.data.permission).toBeUndefined();
        expect(canWrite(permissionAt(root.data.permission, undefined))).toBe(true);
        expect(root.children!.every(c => c.data!.permission === undefined)).toBe(true);
    });

    // A FULL connection maximum must not override a row that says READ.
    it('keeps the row level when the connection claims a higher one', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/a.txt', false)]);
        const root = newRoot();

        await load(root);

        expect(canWrite(permissionAt(root.data.permission, 'FULL'))).toBe(false);
    });

    // The marker names the folder that was listed, not the root, once the user opens one.
    it('stamps a subfolder when that subfolder is the one listed', async () => {
        client.getDirectoryContents.mockResolvedValue([at('/docs', true)]);
        const root = newRoot();
        await load(root);
        const docs = root.children!.find(c => c.data!.name === 'docs')!;
        docs.data!.permission = undefined;
        client.getDirectoryContents.mockResolvedValue([at('/docs/b.txt', false)]);

        await load(root, docs);

        expect(docs.data!.permission).toBe('READ');
    });
});
