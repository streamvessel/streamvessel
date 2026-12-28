import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { TreeNode } from 'primeng/api';
import { ExplorerService } from './explorer.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { S3StateService } from '../../service/s3-state.service';
import { S3Object } from '../../service/dto/s3-object';
import { S3ObjectNode } from './s3-object-node';
import { ConnectionScope, scopeRoot } from '../../common/connection-scope';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ExplorerItem } from '../../common/explorer-item';
import { PlacePermission } from '../../common/access-level';
import { opaqueConnector, OPAQUE_ROOT_ID } from '../../connectors/testing/opaque-connector';
import { spyObj } from '../../../../../testing/spy-obj';

function makeTree(rootId = ''): TreeNode<S3ObjectNode> {
    return { data: { id: rootId, name: '' } as any, children: [] };
}

/** A listed object in bucket `b`: most specs vary only the key. */
function s3Object(key: string, extra: Partial<S3Object> = {}): S3Object {
    return { bucket: 'b', key, size: 1, lastModified: '2026-01-01T00:00:00Z', ...extra };
}

describe('ExplorerService.locateKey', () => {
    let service: ExplorerService;
    let dynamicS3: MockedObject<Connector>;
    let state: MockedObject<S3StateService>;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' } as any;

    beforeEach(() => {
        dynamicS3 = fakeConnector();
        state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath']);
        state.isPathExpanded.mockReturnValue(false);

        TestBed.configureTestingModule({
            providers: [
                ExplorerService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(dynamicS3) },
                { provide: S3StateService, useValue: state },
            ],
        });
        service = TestBed.inject(ExplorerService);
    });

    it('returns the leaf node when fully present in the tree', () => new Promise<void>(resolve => {
        const root = makeTree();
        const obj = s3Object('a/b.txt');
        service.buildTree(sd, root, [obj]);

        service.locateKey(sd, root, 'a/b.txt').subscribe(node => {
            expect(node?.data.name).toBe('b.txt');
            expect(dynamicS3.listItems).not.toHaveBeenCalled();
            resolve();
        });
    }));

    it('lazy-loads missing intermediate folders, returns the leaf', () => new Promise<void>(resolve => {
        const root = makeTree();

        const folder = (id: string, name: string) => ({ id, parentId: '', name, displayPath: id, isFolder: true, extension: '' });
        dynamicS3.listItems.mockImplementation((_sd: any, prefix: string) => {
            if (prefix === '')
                return of({ rows: [folder('a/', 'a')] });
            if (prefix === 'a/')
                return of({ rows: [folder('a/b/', 'b')] });
            return of({ rows: [{ id: 'a/b/c.txt', parentId: 'a/b/', name: 'c.txt',
                        displayPath: 'a/b/c.txt', isFolder: false, extension: 'txt', size: 1 }] });
        });

        service.locateKey(sd, root, 'a/b/c.txt').subscribe(node => {
            expect(node?.data.name).toBe('c.txt');
            expect(dynamicS3.listItems).toHaveBeenCalled();
            resolve();
        });
    }));

    it('returns undefined when leaf is not present even after parent load', () => new Promise<void>(resolve => {
        const root = makeTree();
        dynamicS3.listItems.mockReturnValue(of({ rows: [] }));

        service.locateKey(sd, root, 'gone.txt').subscribe(node => {
            expect(node).toBeUndefined();
            resolve();
        });
    }));

    it('normalizes rootPrefix: locates an absolute key in a scoped (relative) tree', () => new Promise<void>(resolve => {
        const scopedSd: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;
        // The tree is built relative to rootPrefix (explorer strips it); a search
        // result carries the ABSOLUTE key. locateKey must strip rootPrefix to walk.
        const root: TreeNode<S3ObjectNode> = {
            data: { id: 'team/', name: '' } as any,
            children: [
                {
                    data: { id: 'team/sub/', name: 'sub', folder: true } as any,
                    expanded: true,
                    children: [
                        { data: { name: 'file.txt', folder: false, id: 'team/sub/file.txt' } as any },
                    ],
                },
            ],
        };

        service.locateKey(scopedSd, root, 'team/sub/file.txt').subscribe(node => {
            expect(node?.data.name).toBe('file.txt');
            expect(dynamicS3.listItems).not.toHaveBeenCalled();
            resolve();
        });
    }));
});

describe('ExplorerService.removeNode', () => {
    let service: ExplorerService;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [
                ExplorerService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                { provide: S3StateService, useValue: spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath']) },
            ],
        });
        service = TestBed.inject(ExplorerService);
    });

    it('does not throw for a parent-less file node (e.g. a flat search result)', () => {
        const root: TreeNode<S3ObjectNode> = {
            data: { id: '', name: '' } as any,
            children: [
                { data: { id: 'keep.txt', name: 'keep.txt', folder: false } as any, parent: null },
            ],
        };
        // A flat search-result node has no `parent` (undefined), unlike explorer
        // nodes which carry `parent: null` at the root.
        const orphan: TreeNode<S3ObjectNode> = { data: { id: 'archive/log-149.txt', name: 'log-149.txt', folder: false } as any };

        expect(() => service.removeNode(root, orphan)).not.toThrow();
        expect(root.children!.map(n => n.data!.id)).toEqual(['keep.txt']);
    });

    // S3ExplorerComponent prunes its selection by asking whether each selected
    // node still reaches treeRoot through its `parent` links. That only
    // works because removeNode detaches what it removes, so assert it directly:
    // a future change that merely unlinks the array entry would otherwise
    // silently resurrect phantom selections.
    describe('detaches the removed subtree', () => {
        const sd = { connectionId: 'c', rootId: 'b' } as ConnectionScope;

        function treeWith(...keys: string[]): TreeNode<S3ObjectNode> {
            const root = makeTree();
            service.buildTree(sd, root, keys.map(key => s3Object(key)));
            return root;
        }

        function reachesRoot(node: TreeNode<S3ObjectNode>, root: TreeNode<S3ObjectNode>): boolean {
            for (let current = node; current; current = current.parent) {
                if (current === root) {
                    return true;
                }
            }
            return false;
        }

        it('detaches a root-level folder and its children', () => {
            const root = treeWith('docs/one.txt');
            const folder = service.findNode('docs/', root, sd)!;
            const child = service.findNode('docs/one.txt', root, sd)!;
            expect(reachesRoot(child, root)).toBe(true);

            service.removeNode(root, folder);

            expect(reachesRoot(folder, root)).toBe(false);
            expect(reachesRoot(child, root)).toBe(false);
        });

        it('detaches a nested folder and its descendants', () => {
            const root = treeWith('a/b/c/deep.txt');
            const folder = service.findNode('a/b/', root, sd)!;
            const grandchild = service.findNode('a/b/c/deep.txt', root, sd)!;
            expect(reachesRoot(grandchild, root)).toBe(true);

            service.removeNode(root, folder);

            expect(reachesRoot(folder, root)).toBe(false);
            expect(reachesRoot(grandchild, root)).toBe(false);
        });

        it('detaches a removed file', () => {
            const root = treeWith('docs/one.txt');
            const file = service.findNode('docs/one.txt', root, sd)!;

            service.removeNode(root, file);

            expect(reachesRoot(file, root)).toBe(false);
        });
    });
});

describe('ExplorerService.onSort by lastModified', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    function node(name: string, lastModified: string | null): TreeNode<S3ObjectNode> {
        return { data: { name, lastModified } as any };
    }

    it('sorts chronologically, not lexicographically (ascending)', () => {
        // Lexicographic order of these strings is March < December (D < M is
        // false... 'D' < 'M'), which is the WRONG chronological order. The fix
        // must order by actual instant.
        const data = [
            node('dec', 'Mon Dec 01 2025 00:00:00 GMT+0000'),
            node('mar', 'Sat Mar 01 2025 00:00:00 GMT+0000'),
        ];
        service.onSort({ field: 'lastModified', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['mar', 'dec']);
    });

    it('reverses chronological order when descending', () => {
        const data = [
            node('mar', 'Sat Mar 01 2025 00:00:00 GMT+0000'),
            node('dec', 'Mon Dec 01 2025 00:00:00 GMT+0000'),
        ];
        service.onSort({ field: 'lastModified', order: -1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['dec', 'mar']);
    });

    it('keeps a missing date last in ascending order', () => {
        const data = [
            node('none', null),
            node('dec', 'Mon Dec 01 2025 00:00:00 GMT+0000'),
        ];
        service.onSort({ field: 'lastModified', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['dec', 'none']);
    });

    it('keeps a missing date last in descending order, not floated to the top', () => {
        const data = [
            node('none', null),
            node('dec', 'Mon Dec 01 2025 00:00:00 GMT+0000'),
        ];
        service.onSort({ field: 'lastModified', order: -1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['dec', 'none']);
    });
});

describe('ExplorerService.onSort by size', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    function file(name: string, size: number): TreeNode<S3ObjectNode> {
        return { data: { name, folder: false, size } as any };
    }
    function folder(name: string): TreeNode<S3ObjectNode> {
        return { data: { name, folder: true } as any };
    }

    it('puts folders on top A-Z and files smallest-first when ascending', () => {
        const data = [file('big', 900), folder('zeta'), file('small', 1), folder('alpha')];
        service.onSort({ field: 'size', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['alpha', 'zeta', 'small', 'big']);
    });

    it('moves folders to the bottom but keeps them A-Z, files largest-first, when descending', () => {
        const data = [file('small', 1), folder('zeta'), file('big', 900), folder('alpha')];
        service.onSort({ field: 'size', order: -1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['big', 'small', 'alpha', 'zeta']);
    });

    it('orders files by size, not by insertion order, with no folders present', () => {
        const data = [file('mid', 50), file('big', 900), file('small', 1)];
        service.onSort({ field: 'size', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['small', 'mid', 'big']);
    });
});

describe('ExplorerService.findNode', () => {
    let service: ExplorerService;
    let stateService: MockedObject<S3StateService>;
    let s3Service: MockedObject<Connector>;

    beforeEach(() => {
        stateService = spyObj<S3StateService>('S3StateService', ['isPathExpanded']);
        stateService.isPathExpanded.mockReturnValue(false);
        s3Service = fakeConnector();
        service = new ExplorerService(fakeRegistry(s3Service), stateService);
    });

    function buildTree(sd: ConnectionScope, keys: string[]): TreeNode<S3ObjectNode> {
        // Seeded exactly as the component seeds it: a file id comes off the listing
        // key and is absolute, so an unseeded root leaves the two id spaces apart.
        const treeRoot: TreeNode<S3ObjectNode> = { data: { id: scopeRoot(sd), name: '' } as any, children: [] };
        keys.forEach(key => service.addNewS3ObjectToTree(sd, s3Object(key, { bucket: sd.rootId }), treeRoot, false));
        return treeRoot;
    }

    it('finds a node by absolute key in an unscoped tree', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' };
        const treeRoot = buildTree(sd, ['team/projectA/sub/file.txt']);
        const node = service.findNode('team/projectA/sub/file.txt', treeRoot);
        expect(node).toBeDefined();
        expect(node.data.name).toBe('file.txt');
    });

    // Regression: file-move on scoped connection fed findNode the absolute key,
    // but addNewS3ObjectToTree strips rootPrefix before building tree node names.
    // findNode must normalize against rootPrefix so the moved row gets removed
    // from the UI on completion.
    it('finds a node by absolute key in a scoped tree', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/projectA/' };
        const treeRoot = buildTree(sd, ['team/projectA/sub/file.txt']);
        const node = service.findNode('team/projectA/sub/file.txt', treeRoot, sd);
        expect(node).toBeDefined();
        expect(node.data.name).toBe('file.txt');
    });
});

describe('ExplorerService.addNewS3ObjectToTree permission carry', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    // The folder's own marker row (a trailing-slash key) is the one moment its
    // stamped level is in hand — addNewS3ObjectToTree must not discard it.
    it('stamps a folder node from its own marker row', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' };
        const treeRoot: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };

        service.addNewS3ObjectToTree(sd, s3Object('invoices/', { size: 0, permission: 'READ' }), treeRoot, false);

        const folderNode = treeRoot.children.find(n => n.data.name === 'invoices');
        expect(folderNode.data.permission).toBe('READ');
    });
});

// PrimeNG's TreeTable re-parents every row it draws (`serializeNodes(null, value, …)`), so a
// top-level row's `parent` is null once the table has rendered. An upload that replaces a file
// at the root then lands on that row, and its id must not be grown from `parent`.
describe('ExplorerService.addNewS3ObjectToTree over rows the tree-table has drawn', () => {
    let service: ExplorerService;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' };

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    /** What TreeTable.serializeNodes does to the rows it shows. */
    function drawn(treeRoot: TreeNode<S3ObjectNode>): void {
        const walk = (parent: TreeNode<S3ObjectNode> | null, nodes: TreeNode<S3ObjectNode>[]) => nodes?.forEach(node => {
            node.parent = parent;
            if (node.expanded) {
                walk(node, node.children);
            }
        });
        walk(null, treeRoot.children);
    }

    it('replaces a file at the root without a parent link', () => {
        const treeRoot = makeTree();
        service.buildTree(sd, treeRoot, [s3Object('a.txt')]);
        drawn(treeRoot);

        service.buildTree(sd, treeRoot, [s3Object('a.txt', { size: 2 })]);

        expect(treeRoot.children.length).toBe(1);
        const row = treeRoot.children[0];
        expect(row.data.id).toBe('a.txt');
        expect(row.data.size).toBe(2);
    });

    // The fallback is the tree root itself, not any node with an empty id: a scoped root's id is
    // its prefix, and a replaced row's id must keep it, or findNode and removeNode miss the row.
    it('keeps the scope in the id of a file replaced at a scoped root', () => {
        const scoped: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        const treeRoot = makeTree(scopeRoot(scoped));
        service.buildTree(scoped, treeRoot, [s3Object('team/docs/a.txt')]);
        drawn(treeRoot);

        service.buildTree(scoped, treeRoot, [s3Object('team/docs/a.txt', { size: 2 })]);

        expect(treeRoot.children.map(n => [n.data.id, n.data.size])).toEqual([['team/docs/a.txt', 2]]);
    });
});

describe('ExplorerService.onSort by name', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    function file(name: string): TreeNode<S3ObjectNode> {
        return { data: { name, folder: false } as any };
    }
    function folder(name: string): TreeNode<S3ObjectNode> {
        return { data: { name, folder: true } as any };
    }

    it('puts folders first then files, each A-Z, when ascending', () => {
        const data = [file('z.txt'), folder('zebra'), file('a.txt'), folder('apple')];
        service.onSort({ field: 'name', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['apple', 'zebra', 'a.txt', 'z.txt']);
    });

    it('reverses everything when descending: files Z-A first, then folders Z-A', () => {
        const data = [file('z.txt'), folder('zebra'), file('a.txt'), folder('apple')];
        service.onSort({ field: 'name', order: -1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['z.txt', 'a.txt', 'zebra', 'apple']);
    });

    it('keeps folders grouped when descending rather than interleaving them with files', () => {
        const data = [folder('mid'), file('aaa.txt'), file('zzz.txt')];
        service.onSort({ field: 'name', order: -1, data } as any);
        // 'mid' sorts between 'aaa' and 'zzz' alphabetically, so an interleaving
        // bug would place the folder in the middle instead of at the end.
        expect(data.map(n => n.data.name)).toEqual(['zzz.txt', 'aaa.txt', 'mid']);
    });
});

describe('ExplorerService.onSort by extension', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    function file(name: string, extension: string): TreeNode<S3ObjectNode> {
        return { data: { name, folder: false, extension } as any };
    }
    // Real folder nodes carry extension 'Folder' (explorer.service.ts sets it).
    function folder(name: string): TreeNode<S3ObjectNode> {
        return { data: { name, folder: true, extension: 'Folder' } as any };
    }

    it('groups folders ahead of files instead of sorting them under "Folder"', () => {
        // 'Folder' sorts between 'avi' and 'mp4' case-insensitively, so the old
        // behaviour dropped the folder into the middle of the file list.
        const data = [file('a.avi', 'avi'), folder('zeta'), file('m.mp4', 'mp4')];
        service.onSort({ field: 'extension', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['zeta', 'a.avi', 'm.mp4']);
    });

    it('moves folders to the bottom when descending, files reversed', () => {
        const data = [file('a.avi', 'avi'), folder('zeta'), file('m.mp4', 'mp4')];
        service.onSort({ field: 'extension', order: -1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['m.mp4', 'a.avi', 'zeta']);
    });
});

describe('ExplorerService.onSort on a non-sortable column', () => {
    let service: ExplorerService;

    beforeEach(() => {
        service = new ExplorerService(fakeRegistry(fakeConnector()), spyObj<S3StateService>('S3StateService', ['isPathExpanded']));
    });

    // The header template puts [ttSortableColumn] on every <th>, including the
    // blank `actions` column, so clicking it emits a sort for field 'actions'.
    // It must stay a no-op — without the guard, folder grouping would fire.
    it('leaves rows untouched when the field is "actions"', () => {
        const data: TreeNode<S3ObjectNode>[] = [
            { data: { name: 'z.txt', folder: false } as any },
            { data: { name: 'dir', folder: true } as any },
            { data: { name: 'a.txt', folder: false } as any },
        ];
        service.onSort({ field: 'actions', order: 1, data } as any);
        expect(data.map(n => n.data.name)).toEqual(['z.txt', 'dir', 'a.txt']);
    });
});

// The tree is built from scope-RELATIVE keys, and addNewS3ObjectToTree bails on the
// first empty path component — so without the trailing slash 'invoices/2025/Q1/'
// strips to '/Q1/' and every object is dropped, emptying the table.
describe('ExplorerService.buildTree on a scoped connection', () => {
    let service: ExplorerService;

    beforeEach(() => {
        const state = spyObj<S3StateService>('S3StateService', ['isPathExpanded']);
        state.isPathExpanded.mockReturnValue(false);
        service = new ExplorerService(fakeRegistry(fakeConnector()), state);
    });

    // What S3 answers for a folders-only scope: CommonPrefixes, no Contents.
    const listing = (): S3Object[] => ([
        s3Object('invoices/2025/Q1/'),
        s3Object('invoices/2025/Q2/'),
    ]);

    it('renders the scope folders when rootPrefix is trailing-slashed', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'invoices/2025/' };
        const nodes = service.buildTree(sd, makeTree(), listing());
        expect(nodes.map(n => n.data.name)).toEqual(['Q1', 'Q2']);
    });

    it('renders the scope folders when rootPrefix has no trailing slash', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'invoices/2025' };
        const nodes = service.buildTree(sd, makeTree(), listing());
        expect(nodes.map(n => n.data.name)).toEqual(['Q1', 'Q2']);
    });
});

describe('ExplorerService.loadExpandedNodeFiles', () => {
    let service: ExplorerService;
    let dynamicS3: MockedObject<Connector>;
    let state: MockedObject<S3StateService>;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' } as any;

    const file = (id: string, parentId: string, name: string): ExplorerItem => ({ id, parentId, name, displayPath: id, isFolder: false, extension: 'txt', size: 1 });

    beforeEach(() => {
        dynamicS3 = fakeConnector();
        state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath', 'getAllExpandedPaths']);
        state.isPathExpanded.mockReturnValue(false);

        TestBed.configureTestingModule({
            providers: [
                ExplorerService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(dynamicS3) },
                { provide: S3StateService, useValue: state },
            ],
        });
        service = TestBed.inject(ExplorerService);
    });

    // The address a manual expand asks with, unchanged. A row that is both a file and a
    // parent holds an address ending in no slash, and re-deriving one would list the
    // sibling folder of that name instead.
    it('restores a folder by the address it was saved under', () => new Promise<void>(resolve => {
        state.getAllExpandedPaths.mockReturnValue(['docs/']);
        dynamicS3.listItems.mockReturnValue(of({ rows: [file('docs/a.txt', 'docs/', 'a.txt')] }));

        service.loadExpandedNodeFiles(sd, makeTree()).subscribe(() => {
            expect(dynamicS3.listItems).toHaveBeenCalledWith(sd, 'docs/');
            resolve();
        });
    }));

    // Collapsing a folder forgets only its own address, so a folder saved inside it stays
    // saved. Opening its ancestors to reach it would reopen what the user shut — showing a
    // folder that holds one child and none of its real contents, which PrimeNG will not
    // re-list while it already looks open.
    it('leaves an ancestor shut when only something inside it was saved', () => new Promise<void>(resolve => {
        state.getAllExpandedPaths.mockReturnValue(['a/b/']);
        state.isPathExpanded.mockImplementation((_sd: any, id: string) => id === 'a/b/');
        dynamicS3.listItems.mockReturnValue(of({ rows: [file('a/b/x.txt', 'a/b/', 'x.txt')] }));
        const root = makeTree();

        service.loadExpandedNodeFiles(sd, root).subscribe(() => {
            const a = root.children.find(n => n.data.id === 'a/');
            expect(a.expanded).toBeFalsy();
            expect(a.children[0].expanded).toBe(true);
            resolve();
        });
    }));

    // The whole-repository listing GitHub cannot serve. Asking for one leaves the tree in
    // the error state before the root is ever listed, which is what kept this view S3-only.
    it('never asks for a listing of raw keys', () => new Promise<void>(resolve => {
        state.getAllExpandedPaths.mockReturnValue(['docs/']);

        service.loadExpandedNodeFiles(sd, makeTree()).subscribe(() => {
            expect(dynamicS3.list).not.toHaveBeenCalled();
            resolve();
        });
    }));

    // The stored value is already absolute, so absolutising it again would ask a scoped
    // connection for team/docs/team/docs/a/ — the failure this whole change most easily
    // introduces, and invisible on an unscoped connection.
    it('restores a scoped folder without prefixing its address twice', () => new Promise<void>(resolve => {
        const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as ConnectionScope;
        state.getAllExpandedPaths.mockReturnValue(['team/docs/a/']);
        dynamicS3.listItems.mockReturnValue(of({ rows: [file('team/docs/a/x.txt', 'team/docs/a/', 'x.txt')] }));
        const root: TreeNode<S3ObjectNode> = { data: { id: 'team/docs/', name: '' } as any, children: [] };

        service.loadExpandedNodeFiles(scoped, root).subscribe(() => {
            expect(dynamicS3.listItems).toHaveBeenCalledWith(scoped, 'team/docs/a/');
            resolve();
        });
    }));

    // Ids that carry no hierarchy at all, which is what a repository's do: the chain the
    // connector answers with is the only way back to where a saved folder hangs.
    it('hangs a saved folder off the chain its connector names', () => new Promise<void>(resolve => {
        const connector = opaqueConnector([
            { id: 'F1', parentId: OPAQUE_ROOT_ID, name: 'reports', isFolder: true },
            { id: 'F2', parentId: 'F1', name: 'q1', isFolder: true },
            { id: 'F3', parentId: 'F2', name: 'note.txt', isFolder: false },
        ]);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                ExplorerService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: S3StateService, useValue: state },
            ],
        });
        service = TestBed.inject(ExplorerService);
        state.getAllExpandedPaths.mockReturnValue(['F2']);
        const root = makeTree(OPAQUE_ROOT_ID);

        service.loadExpandedNodeFiles(sd, root).subscribe(() => {
            const reports = root.children[0];
            expect(reports.data.name).toBe('reports');
            // Grafted so the saved folder has somewhere to hang, but not opened: only F2
            // was saved. Expanding it lists it in full, with q1 already open inside.
            expect(reports.expanded).toBeFalsy();
            const q1 = reports.children[0];
            expect(q1.data.id).toBe('F2');
            expect(q1.expanded).toBe(true);
            expect(q1.children.map(child => child.data.name)).toEqual(['note.txt']);
            resolve();
        });
    }));

    it('answers with the tree as it stands when nothing saved is open', () => new Promise<void>(resolve => {
        state.getAllExpandedPaths.mockReturnValue(['b/']);
        const root = makeTree();
        const kept: TreeNode<S3ObjectNode> = { parent: root, leaf: true, data: { id: 'keep.txt', name: 'keep.txt' } as any };
        root.children.push(kept);

        service.loadExpandedNodeFiles(sd, root, 'a/new/').subscribe(nodes => {
            expect(nodes).toEqual([kept]);
            expect(dynamicS3.listItems).not.toHaveBeenCalled();
            resolve();
        });
    }));

    describe('under a renamed folder', () => {
        const folder = (id: string, parentId: string, name: string): ExplorerItem => ({ id, parentId, name, displayPath: id, isFolder: true, extension: '' });

        function treeWithNewFolder(expanded: boolean): TreeNode<S3ObjectNode> {
            const root = makeTree();
            const a: TreeNode<S3ObjectNode> = { parent: root, data: { id: 'a/', name: 'a', folder: true } as any, children: [] };
            const renamed: TreeNode<S3ObjectNode> = { parent: a, expanded, data: { id: 'a/new/', name: 'new', folder: true } as any };
            a.children.push(renamed);
            root.children.push(a);
            return root;
        }

        beforeEach(() => {
            state.getAllExpandedPaths.mockReturnValue(['a/new/', 'a/new/sub/', 'b/']);
            state.isPathExpanded.mockImplementation((_sd: any, id: string) => ['a/new/', 'a/new/sub/', 'b/'].includes(id));
            dynamicS3.listItems.mockImplementation((_sd: any, id: string) => of({ rows: id === 'a/new/'
                    ? [folder('a/new/sub/', 'a/new/', 'sub')]
                    : [file(id + 'x.txt', id, 'x.txt')] }));
        });

        for (const [shape, expanded] of [['left closed by its per-object insert', false],
            ['marked open by a re-list but never loaded', true]] as const) {
            it(`opens and loads a renamed folder ${shape}, with the open folder inside it`, () => new Promise<void>(resolve => {
                const root = treeWithNewFolder(expanded);

                service.loadExpandedNodeFiles(sd, root, 'a/new/').subscribe(() => {
                    const renamed = root.children[0].children[0];
                    expect(renamed.expanded).toBe(true);
                    const sub = renamed.children.find(child => child.data.id === 'a/new/sub/');
                    expect(sub.expanded).toBe(true);
                    expect(sub.children.map(child => child.data.name)).toEqual(['x.txt']);
                    expect(dynamicS3.listItems).not.toHaveBeenCalledWith(sd, 'b/');
                    resolve();
                });
            }));
        }
    });

    // A saved folder can legitimately be gone — a deleted branch, a deleted prefix — and
    // one of those used to cost the whole restore, leaving a blank tree.
    it('keeps the folders that are still there when one has gone', () => new Promise<void>((resolve, reject) => {
        state.getAllExpandedPaths.mockReturnValue(['gone/', 'docs/']);
        dynamicS3.listItems.mockImplementation((_sd: any, id: string) => id === 'gone/'
            ? throwError(() => new Error('no such folder'))
            : of({ rows: [file('docs/a.txt', 'docs/', 'a.txt')] }));
        const root = makeTree();

        service.loadExpandedNodeFiles(sd, root).subscribe({
            next: () => {
                const docs = root.children.find(child => child.data.name === 'docs');
                expect(docs.children.map(child => child.data.name)).toEqual(['a.txt']);
                resolve();
            },
            error: err => reject(err instanceof Error ? err : new Error(String(err))),
        });
    }));
});

// A node's id is its absolute address. On a scoped connection the builder strips
// the root prefix from every key, so only the seeded tree root keeps the ids absolute.
describe('ExplorerService node addresses', () => {
    let service: ExplorerService;
    let connector: MockedObject<Connector>;

    const scoped: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as any;

    function scopedRoot(): TreeNode<S3ObjectNode> {
        return { data: { id: 'team/docs/', name: '' } as any, children: [] };
    }

    beforeEach(() => {
        connector = fakeConnector();
        const state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath']);
        state.isPathExpanded.mockReturnValue(false);
        service = new ExplorerService(fakeRegistry(connector), state);
    });

    it('addresses a folder on a scoped connection by its absolute id', () => {
        const root = scopedRoot();
        service.buildTree(scoped, root, [s3Object('team/docs/a/b/note.txt')]);

        const a = root.children[0];
        expect(a.data.id).toBe('team/docs/a/');
        expect(a.children[0].data.id).toBe('team/docs/a/b/');
    });

    it('takes a file id straight from the listing key', () => {
        const root = scopedRoot();
        service.buildTree(scoped, root, [s3Object('team/docs/a/note.txt')]);

        expect(root.children[0].children[0].data.id).toBe('team/docs/a/note.txt');
    });

    it('lists a folder by its own id, trailing slash and all', () => {
        const root = scopedRoot();
        service.buildTree(scoped, root, [s3Object('team/docs/a/')]);
        connector.listItems.mockReturnValue(of({ rows: [] }));

        service.loadFiles(scoped, root, root.children[0]).subscribe();

        expect(connector.listItems).toHaveBeenCalledWith(scoped, 'team/docs/a/');
    });
});

describe('ExplorerService.removeNode matches by address', () => {
    let service: ExplorerService;
    const sd = { connectionId: 'c', rootId: 'b' } as ConnectionScope;

    let connector: MockedObject<Connector>;

    beforeEach(() => {
        const state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath']);
        state.isPathExpanded.mockReturnValue(false);
        connector = fakeConnector();
        service = new ExplorerService(fakeRegistry(connector), state);
    });

    // A key 'docs' and a prefix 'docs/' are two different objects. Filtering by name
    // alone took both out.
    it('leaves a same-named file sibling when a folder is removed', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        const folder: TreeNode<S3ObjectNode> = {
            parent: root, children: [], data: { id: 'docs/', name: 'docs', folder: true } as any,
        };
        const file: TreeNode<S3ObjectNode> = {
            parent: root, data: { id: 'docs', name: 'docs', folder: false } as any,
        };
        root.children = [folder, file];

        service.removeNode(root, folder);

        expect(root.children.map(n => n.data.id)).toEqual(['docs']);
    });

    // A transfer result can arrive for a key outside a scoped pane's root — the destination
    // insert compares connection and bucket, not scope. The row is built anyway, and its
    // address has to match where it was hung, or nothing can find it again to remove it.
    it('addresses a row built from a key outside the pane scope', () => {
        const scopedSd = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as ConnectionScope;
        const root: TreeNode<S3ObjectNode> = { data: { id: 'team/docs/', name: '' } as any, children: [] };

        service.buildTree(scopedSd, root, [
            s3Object('other/x.txt'),
        ]);
        const leaf = root.children[0].children[0];

        expect(service.findNode(leaf.data.id, root, scopedSd)).toBe(leaf);
    });

    // A bucket can hold an object 'notes' and objects under 'notes/' at once, and the tree
    // has one node for both. Its address is then the file's key, which carries no trailing
    // slash — so growing a child's address from it must put the separator back.
    // A bucket can hold the object 'docs' and the prefix 'docs/' at once, and a listing
    // returns both, so the tree now holds two rows with the same label. Asking for one by
    // key has to answer with the one that was asked for.
    // The other direction of the same clash: creating the folder 'docs' where the object
    // 'docs' already sits. The marker key ends in a slash, so the named segment is a
    // folder — landing it on the file would hide the new folder and re-level the file.
    it('creates a folder beside the object that shares its name', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        root.children.push({
            parent: root, leaf: true,
            data: { id: 'docs', name: 'docs', folder: false, permission: 'READ' } as any,
        });

        service.buildTree(sd, root, [
            s3Object('docs/', { permission: 'FULL' }),
        ]);

        expect(root.children.map(c => c.data.id).sort()).toEqual(['docs', 'docs/']);
        expect(root.children.find(c => c.data.id === 'docs')!.data.permission).toBe('READ');
    });

    // Upload, create-folder and copy results still arrive as raw keys. Matching a row by
    // its label would turn the folder 'docs/' into a file when the object 'docs' lands.
    it('inserts an object beside the folder that shares its name', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        root.children.push({
            parent: root, leaf: false,
            data: { id: 'docs/', name: 'docs', folder: true } as any, children: [],
        });

        service.buildTree(sd, root, [
            s3Object('docs'),
        ]);

        expect(root.children.map(c => c.data.id).sort()).toEqual(['docs', 'docs/']);
        expect(root.children.find(c => c.data.id === 'docs/')!.data.folder).toBe(true);
    });

    // The other half of locateKey: when the row is not in the tree yet it lists the folder
    // and looks again, and that second look has to want the same shape as the first.
    it('locates a file it had to load, not the folder beside it', () => new Promise<void>(resolve => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        connector.listItems.mockReturnValue(of({
            rows: [
                { id: 'docs/', parentId: '', name: 'docs', displayPath: 'docs', isFolder: true, extension: '' },
                { id: 'docs', parentId: '', name: 'docs', displayPath: 'docs', isFolder: false, extension: '' },
            ],
        } as any));

        service.locateKey(sd, root, 'docs').subscribe(found => {
            expect(found?.data.id).toBe('docs');
            resolve();
        });
    }));

    // What a bucket-search result walks. Selecting the folder would put the wrong row's
    // actions on screen — delete among them.
    it('locates the file, not the folder of the same name', () => new Promise<void>(resolve => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        service.buildTree(sd, root, [
            s3Object('docs'),
        ]);
        root.children.push({
            parent: root, leaf: false,
            data: { id: 'docs/', name: 'docs', folder: true } as any, children: [],
        });

        service.locateKey(sd, root, 'docs').subscribe(found => {
            expect(found?.data.id).toBe('docs');
            resolve();
        });
    }));

    it('tells a file from a folder of the same name', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        service.buildTree(sd, root, [
            s3Object('docs'),
        ]);
        root.children.push({
            parent: root, leaf: false,
            data: { id: 'docs/', name: 'docs', folder: true } as any, children: [],
        });

        expect(service.findNode('docs', root, sd)?.data.id).toBe('docs');
        expect(service.findNode('docs/', root, sd)?.data.id).toBe('docs/');
    });

    it('addresses a row under a folder that is also a file', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        service.buildTree(sd, root, [
            s3Object('notes'),
        ]);
        service.buildTree(sd, root, [
            s3Object('notes/sub/y.txt'),
        ]);

        const notes = root.children[0];

        expect(notes.data.id).toBe('notes');
        expect(notes.children[0].data.id).toBe('notes/sub/');
    });

    // What rowTrackBy returns, and it must stay stable: ids used to be minted per rebuild,
    // so re-listing the same folder produced all-new keys. Reusing a row for a DIFFERENT
    // object would be the bug, and cannot happen — no two rows in one tree share an address.
    it('gives a row the same key across a rebuild', () => {
        const listing = [
            s3Object('a/1.txt'),
            s3Object('a/b/2.txt'),
        ];
        const keys = () => {
            const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
            service.buildTree(sd, root, listing);
            const seen: string[] = [];
            const walk = (n: TreeNode<S3ObjectNode>) => (n.children ?? []).forEach(c => { seen.push(c.data.id); walk(c); });
            walk(root);
            return seen;
        };

        const first = keys();

        expect(keys()).toEqual(first);
        expect(new Set(first).size).toBe(first.length);
    });

    // Not a statement about removal — the old name filter only ever looked at one parent's
    // children, so this passed before too. It guards the descent: finding 'a/x/' now grows an
    // id per level, and a level that grew the wrong id would return the other branch's folder.
    it('walks to the right folder when two parents hold the same name', () => {
        const root: TreeNode<S3ObjectNode> = { data: { id: '', name: '' } as any, children: [] };
        service.buildTree(sd, root, [
            s3Object('a/x/1.txt'),
            s3Object('b/x/2.txt'),
        ]);

        service.removeNode(root, service.findNode('a/x/', root, sd)!);

        expect(service.findNode('a/x/', root, sd)).toBeUndefined();
        expect(service.findNode('b/x/2.txt', root, sd)?.data.id).toBe('b/x/2.txt');
    });
});

// The lazy path asks for one folder's ROWS. A row already carries its address, its
// name, its size, its date and its own level, so nothing here is re-derived by
// splitting a key.
describe('ExplorerService.loadFiles reads listing rows', () => {
    let service: ExplorerService;
    let connector: MockedObject<Connector>;
    let state: MockedObject<S3StateService>;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' } as any;
    const scoped: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as any;

    function folderRow(id: string, name: string, permission?: PlacePermission): ExplorerItem {
        return { id, parentId: '', name, displayPath: id, isFolder: true, extension: '', permission };
    }

    function fileRow(id: string, name: string, extra: Partial<ExplorerItem> = {}): ExplorerItem {
        return {
            id, parentId: '', name, displayPath: id, isFolder: false, extension: 'txt',
            size: 42, lastModified: '2026-01-05T09:07:03', ...extra,
        };
    }

    beforeEach(() => {
        connector = fakeConnector();
        state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath']);
        state.isPathExpanded.mockReturnValue(false);
        service = new ExplorerService(fakeRegistry(connector), state);
    });

    // Exactly two arguments: foldersOnly would drop every file from the table.
    it('asks for the folder rows and passes no listing options', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [] }));

        service.loadFiles(sd, root, root).subscribe(() => {
            expect(connector.listItems).toHaveBeenCalledWith(sd, '');
            expect(connector.list).not.toHaveBeenCalled();
            resolve();
        });
    }));

    it('builds one node per row, addressed by the row id', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({
            rows: [folderRow('docs/', 'docs'), fileRow('a.txt', 'a.txt')],
        }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes.map(n => n.data.id)).toEqual(['docs/', 'a.txt']);
            expect(nodes.map(n => n.data.name)).toEqual(['docs', 'a.txt']);
            expect(nodes.map(n => n.data.folder)).toEqual([true, false]);
            resolve();
        });
    }));

    it('renders a ranked listing in the order the connector asked for', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({
            rows: [
                { ...folderRow('artifacts/', 'artifacts'), rank: 2 },
                { ...folderRow('code/', 'code'), rank: 0 },
                { ...folderRow('releases/', 'releases'), rank: 1 },
            ],
        }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes.map(n => n.data.name)).toEqual(['code', 'releases', 'artifacts']);
            resolve();
        });
    }));

    // A node outlives the listing that made it, so a rank copied only when present would
    // leave the earlier listing's rank on a row the new one no longer ranks.
    it('drops a rank the next listing does not carry', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({
            rows: [{ ...folderRow('docs/', 'docs'), rank: 0 }],
        }));

        service.loadFiles(sd, root, root).subscribe(() => {
            connector.listItems.mockReturnValue(of({ rows: [folderRow('docs/', 'docs')] }));
            service.loadFiles(sd, root, root).subscribe(nodes => {
                expect(nodes[0].data.rank).toBeUndefined();
                resolve();
            });
        });
    }));

    it('carries a file row size and date onto the node', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [fileRow('a.txt', 'a.txt')] }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes[0].data.size).toBe(42);
            expect(nodes[0].data.lastModified).toBe('2026-01-05T09:07:03');
            expect(nodes[0].data.extension).toBe('txt');
            resolve();
        });
    }));

    // A listing row says extension '' for a folder; the Type column renders whatever
    // the node holds, and it has read 'Folder' there since this view shipped.
    it('keeps the Folder label the type column shows', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [folderRow('docs/', 'docs')] }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes[0].data.extension).toBe('Folder');
            resolve();
        });
    }));

    // A file's own level used to ride on its S3Object. Dropped rather than moved onto
    // the node, toExplorerItem reports undefined, which resolves to the connection
    // maximum — every file on a shared or scoped connection silently widens.
    it('keeps a file row own level on the node', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({
            rows: [fileRow('a.txt', 'a.txt', { permission: 'READ' })],
        }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes[0].data.permission).toBe('READ');
            resolve();
        });
    }));

    it('keeps a folder row own level on the node', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [folderRow('docs/', 'docs', 'NONE')] }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes[0].data.permission).toBe('NONE');
            resolve();
        });
    }));

    // What the folder's own marker row used to stamp.
    it('stamps the listed folder from the listing answer about itself', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [], folderPermission: 'READ' }));

        service.loadFiles(sd, root, root).subscribe(() => {
            expect(root.data.permission).toBe('READ');
            resolve();
        });
    }));

    // Absent is "no answer", not "unrestricted": overwriting on a listing that carries
    // none would widen the folder every time one with no marker row is re-listed.
    it('leaves a stamped folder alone when the listing answers nothing about it', () => new Promise<void>(resolve => {
        const root = makeTree();
        root.data.permission = 'READ';
        connector.listItems.mockReturnValue(of({ rows: [] }));

        service.loadFiles(sd, root, root).subscribe(() => {
            expect(root.data.permission).toBe('READ');
            resolve();
        });
    }));

    it('hangs the rows under the node that was listed', () => new Promise<void>(resolve => {
        const root = makeTree();
        const docs: TreeNode<S3ObjectNode> = {
            parent: root, leaf: false, data: { id: 'docs/', name: 'docs', folder: true } as any,
        };
        root.children = [docs];
        connector.listItems.mockReturnValue(of({ rows: [fileRow('docs/a.txt', 'a.txt')] }));

        service.loadFiles(sd, root, docs).subscribe(nodes => {
            expect(connector.listItems).toHaveBeenCalledWith(sd, 'docs/');
            expect(docs.children.map(c => c.data.id)).toEqual(['docs/a.txt']);
            expect(nodes.map(n => n.data.id)).toEqual(['docs/']);
            resolve();
        });
    }));

    // Re-listing a folder must reuse the row that is already there — a second node for
    // the same address doubles the row and orphans whatever was open under it.
    it('reuses a row already in the tree on a re-list', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValue(of({ rows: [folderRow('docs/', 'docs')] }));

        service.loadFiles(sd, root, root).subscribe(first => {
            const node = first[0];
            node.expanded = true;
            service.loadFiles(sd, root, root).subscribe(second => {
                expect(second.length).toBe(1);
                expect(second[0]).toBe(node);
                expect(second[0].expanded).toBe(true);
                resolve();
            });
        });
    }));

    // The saved-open-folders entry is the row's address now. On a scoped connection the
    // address and the joined labels differ by the whole root prefix.
    it('asks whether a folder is open by its address, not by its label', () => new Promise<void>(resolve => {
        const root: TreeNode<S3ObjectNode> = { data: { id: 'team/docs/', name: '' } as any, children: [] };
        connector.listItems.mockReturnValue(of({ rows: [folderRow('team/docs/a/', 'a')] }));

        service.loadFiles(scoped, root, root).subscribe(() => {
            expect(state.isPathExpanded).toHaveBeenCalledWith(scoped, 'team/docs/a/');
            resolve();
        });
    }));

    it('opens a folder the saved state says is open', () => new Promise<void>(resolve => {
        const root = makeTree();
        state.isPathExpanded.mockImplementation((_sd: any, id: string) => id === 'docs/');
        connector.listItems.mockReturnValue(of({
            rows: [folderRow('docs/', 'docs'), folderRow('other/', 'other')],
        }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            expect(nodes.find(n => n.data.id === 'docs/').expanded).toBe(true);
            expect(nodes.find(n => n.data.id === 'other/').expanded).toBeFalsy();
            resolve();
        });
    }));
});

// The tree browses an archive the way the Explorer does: the connector names the folder its
// contents list under, and the row stays the archive file, so its own actions are untouched.
describe('ExplorerService on an archive', () => {
    let service: ExplorerService;
    let connector: MockedObject<Connector>;
    let state: MockedObject<S3StateService>;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' } as any;

    const row = (id: string, isFolder = false): ExplorerItem => ({
        id, parentId: '', name: id.replace(/\/$/, '').split(/!?\//).pop(), displayPath: id, isFolder,
        extension: isFolder ? '' : 'zip', size: 9,
    });

    beforeEach(() => {
        connector = fakeConnector();
        connector.openAsFolder.mockImplementation((item: ExplorerItem) => !item.isFolder && item.name.endsWith('.zip') ? `${item.id}!/` : undefined);
        state = spyObj<S3StateService>('S3StateService', ['isPathExpanded', 'saveExpandedPath', 'getAllExpandedPaths']);
        state.isPathExpanded.mockReturnValue(false);
        service = new ExplorerService(fakeRegistry(connector), state);
    });

    it('lists an archive as an expandable file and expands it to its contents', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockReturnValueOnce(of({ rows: [row('dir/a.zip'), row('dir/a.txt')] })).mockReturnValueOnce(of({ rows: [row('dir/a.zip!/docs/', true)] }));

        service.loadFiles(sd, root, root).subscribe(nodes => {
            const zip = nodes.find(n => n.data.id === 'dir/a.zip');
            const txt = nodes.find(n => n.data.id === 'dir/a.txt');
            expect(zip.data).toEqual(expect.objectContaining({ id: 'dir/a.zip', folder: false, contentsId: 'dir/a.zip!/' }));
            expect(zip.leaf).toBe(false);
            expect(txt.leaf, 'anything else stays a leaf').toBe(true);

            service.loadFiles(sd, root, zip).subscribe(() => {
                expect(vi.mocked(connector.listItems).mock.lastCall[1]).toBe('dir/a.zip!/');
                expect(zip.children.map(n => n.data.id)).toEqual(['dir/a.zip!/docs/']);
                resolve();
            });
        });
    }));

    it('marks an archive that arrives as an object, as an upload does', () => {
        const root = makeTree();
        service.buildTree(sd, root, [s3Object('up/new.zip')]);

        const zip = root.children[0].children[0];
        expect(zip.data.contentsId).toBe('up/new.zip!/');
        expect(zip.leaf).toBe(false);
    });

    // Remembered open under the id it lists, so a restore asks the archive for its contents
    // and hangs them under the archive's row rather than a second row of that name.
    it('reopens an archive saved open onto its own row', () => new Promise<void>(resolve => {
        const root = makeTree();
        root.children.push({ parent: root, leaf: false,
            data: { id: 'a.zip', name: 'a.zip', folder: false, contentsId: 'a.zip!/' } });
        state.getAllExpandedPaths.mockReturnValue(['a.zip!/']);
        state.isPathExpanded.mockImplementation((_sd: any, id: string) => id === 'a.zip!/');
        connector.ancestors.mockReturnValue(of([
            { id: '', parentId: '', name: 'b', displayPath: '', isFolder: true, extension: '' },
            { id: 'a.zip!/', parentId: '', name: 'a.zip', displayPath: 'a.zip!/', isFolder: true, extension: '' },
        ]));
        connector.listItems.mockReturnValue(of({ rows: [row('a.zip!/x.zip')] }));

        service.loadExpandedNodeFiles(sd, root).subscribe(() => {
            expect(connector.listItems).toHaveBeenCalledWith(sd, 'a.zip!/');
            expect(root.children.length, 'no second a.zip row').toBe(1);
            expect(root.children[0].expanded).toBe(true);
            expect(root.children[0].children.map(n => n.data.id)).toEqual(['a.zip!/x.zip']);
            resolve();
        });
    }));

    // A reload restores before it lists the root, so the archive's row is not there yet:
    // what the restore grafts must become that row when the listing brings it, not a second.
    it('reopens an archive saved open into a single row when the restore runs first', () => new Promise<void>(resolve => {
        const root = makeTree();
        state.getAllExpandedPaths.mockReturnValue(['a.zip!/']);
        state.isPathExpanded.mockImplementation((_sd: any, id: string) => id === 'a.zip!/');
        connector.ancestors.mockReturnValue(of([
            { id: '', parentId: '', name: 'b', displayPath: '', isFolder: true, extension: '' },
            { id: 'a.zip!/', parentId: '', name: 'a.zip', displayPath: 'a.zip!/', isFolder: true, extension: '' },
        ]));
        connector.listItems.mockImplementation((_sd: any, id: string) => of(id === 'a.zip!/'
            ? { rows: [row('a.zip!/x.txt')], folderPermission: 'READ' as const }
            : { rows: [{ ...row('a.zip'), permission: 'FULL' as const }] }));

        service.loadExpandedNodeFiles(sd, root).subscribe(() => {
            service.loadFiles(sd, root, root).subscribe(nodes => {
                expect(nodes.length, 'one a.zip row').toBe(1);
                const zip = nodes[0];
                expect(zip.data).toEqual(expect.objectContaining({
                    id: 'a.zip', folder: false, contentsId: 'a.zip!/', permission: 'FULL', contentsPermission: 'READ',
                }));
                expect(zip.expanded).toBe(true);
                expect(zip.children.map(n => n.data.id)).toEqual(['a.zip!/x.txt']);
                resolve();
            });
        });
    }));

    // The archive's own level decides what may be done to the archive; its contents' level
    // only what may be done inside it.
    it('keeps the archive row its own level when its contents list as read-only', () => new Promise<void>(resolve => {
        const root = makeTree();
        root.children.push({ parent: root, leaf: false,
            data: { id: 'a.zip', name: 'a.zip', folder: false, contentsId: 'a.zip!/', permission: 'FULL' } });
        connector.listItems.mockReturnValue(of({ rows: [row('a.zip!/x.txt')], folderPermission: 'READ' }));

        service.loadFiles(sd, root, root.children[0]).subscribe(() => {
            expect(root.children[0].data.permission).toBe('FULL');
            expect(root.children[0].data.contentsPermission).toBe('READ');
            resolve();
        });
    }));

    it('finds a search hit inside an archive and remembers the archive open by its contents id', () => new Promise<void>(resolve => {
        const root = makeTree();
        connector.listItems.mockImplementation((_sd: any, id: string) => of(id === '' ? { rows: [row('a.zip')] }
            : id === 'a.zip!/' ? { rows: [row('a.zip!/docs/', true)] }
                : { rows: [row('a.zip!/docs/x.txt')] }));

        service.locateKey(sd, root, 'a.zip!/docs/x.txt').subscribe(node => {
            expect(node?.data.id).toBe('a.zip!/docs/x.txt');
            expect(state.saveExpandedPath).toHaveBeenCalledWith(sd, 'a.zip!/');
            resolve();
        });
    }));

    // Real keys under a.zip/ are a folder of that name, never rows of the archive.
    it('files a real key under the archive\'s name in a folder, not in the archive', () => {
        const root = makeTree();
        root.children.push({ parent: root, leaf: false,
            data: { id: 'a.zip', name: 'a.zip', folder: false, contentsId: 'a.zip!/' } });

        service.buildTree(sd, root, [s3Object('a.zip/real.txt')]);

        const folder = root.children.find(n => n.data.id === 'a.zip/');
        expect(folder?.children?.map(n => n.data.id)).toEqual(['a.zip/real.txt']);
        expect(root.children.find(n => n.data.id === 'a.zip').children).toBeUndefined();
    });

    it('detaches the contents of an archive row it removes', () => {
        const root = makeTree();
        const zip: TreeNode<S3ObjectNode> = { parent: root, leaf: false,
            data: { id: 'a.zip', name: 'a.zip', folder: false, contentsId: 'a.zip!/' } };
        const entry: TreeNode<S3ObjectNode> = { parent: zip, data: { id: 'a.zip!/x.txt', name: 'x.txt' } };
        zip.children = [entry];
        root.children.push(zip);

        service.removeNode(root, zip);

        expect(entry.parent).toBeNull();
    });
});


describe('ExplorerService — rows a transfer took away', () => {
    let service: ExplorerService;
    let connector: MockedObject<Connector>;
    const sd: ConnectionScope = { connectionId: 'c', rootId: 'b' } as any;
    const folder = (id: string): ExplorerItem => ({
        id, parentId: id.replace(/[^/]+\/$/, ''), name: id.replace(/\/$/, '').split('/').pop()!,
        displayPath: id, isFolder: true, extension: '',
    });
    const file = (id: string): ExplorerItem => ({
        id, parentId: id.replace(/[^/]+$/, ''), name: id.split('/').pop()!, displayPath: id,
        isFolder: false, extension: 'log', size: 1,
    });
    const names = (node: TreeNode<S3ObjectNode> | undefined) => (node?.children ?? []).map(child => child.data.id);
    /** The tree as a reload of a/x/c/ left it, with everything moved out of c/. */
    function deepTree(): TreeNode<S3ObjectNode> {
        const root = makeTree();
        service.buildTree(sd, root, [
            s3Object('a/x/c/'),
            s3Object('a/keep/'),
        ]);
        return root;
    }
    function serverHolds(byId: Record<string, ExplorerItem[]>): void {
        connector.listItems.mockImplementation((_sd: any, id: string) => of({ rows: byId[id] ?? [] }));
    }

    beforeEach(() => {
        connector = fakeConnector();
        TestBed.configureTestingModule({
            providers: [
                ExplorerService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: S3StateService, useValue: { isPathExpanded: () => false, saveExpandedPath: () => { } } },
            ],
        });
        service = TestBed.inject(ExplorerService);
    });

    // The next page is fetched ahead, so it can still name a row that has since moved.
    it('keeps a removed row out of a later page', () => {
        const root = makeTree();
        connector.listItemsPage!.mockImplementation((_sd: any, _id: string, opts?: any) => of(opts?.token
            ? { rows: [file('m.log'), file('n.log')] }
            : { rows: [file('a.log')], nextToken: 't1' }));
        service.loadFiles(sd, root, root).subscribe();

        service.markRemoved(root, 'm.log');
        service.loadMore(root, root.children!.find(child => child.data.more)!);

        expect(names(root)).toEqual(['a.log', 'n.log']);
    });

    // Moving everything out of a/x/c/ empties c/ and x/: an S3 folder exists only while
    // something sits under it.
    it('drops a folder emptied by a move, and every folder above it that it emptied', () => {
        const root = deepTree();
        serverHolds({ '': [folder('a/')], 'a/': [folder('a/keep/')], 'a/x/': [] });

        service.pruneEmptied(sd, root, service.findNode('a/x/c/', root, sd)!).subscribe();

        expect(names(root)).toEqual(['a/']);
        expect(names(service.findNode('a/', root, sd))).toEqual(['a/keep/']);
    });

    it('keeps a row that arrived while the parent was being listed', () => {
        const root = deepTree();
        const listing = new Subject<{
            rows: ExplorerItem[];
        }>();
        connector.listItems.mockReturnValue(listing);

        service.pruneEmptied(sd, root, service.findNode('a/x/c/', root, sd)!).subscribe();
        service.buildTree(sd, root, [s3Object('a/x/new.log')]);
        listing.next({ rows: [] });
        listing.complete();

        expect(service.findNode('a/x/new.log', root, sd), 'the new row stays').toBeDefined();
        expect(service.findNode('a/x/c/', root, sd), 'the emptied folder goes').toBeUndefined();
    });

    // A folder made with New folder has a marker of its own, and stays when emptied.
    it('keeps an emptied folder its parent still lists', () => {
        const root = deepTree();
        serverHolds({ 'a/x/': [folder('a/x/c/')] });

        service.pruneEmptied(sd, root, service.findNode('a/x/c/', root, sd)!).subscribe();

        expect(service.findNode('a/x/c/', root, sd)).toBeDefined();
    });

    // The folder may sit on a later page: only a complete listing can say it is gone.
    it('removes nothing when the parent has more pages than one', () => {
        const root = deepTree();
        connector.listItemsPage!.mockReturnValue(of({ rows: [], nextToken: 't1' }));

        service.pruneEmptied(sd, root, service.findNode('a/x/c/', root, sd)!).subscribe();

        expect(service.findNode('a/x/c/', root, sd)).toBeDefined();
    });
});
