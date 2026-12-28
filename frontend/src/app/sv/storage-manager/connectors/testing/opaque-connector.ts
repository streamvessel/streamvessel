import type { MockedObject } from 'vitest';
import { of } from 'rxjs';
import { ExplorerItem } from '../../common/explorer-item';
import { PlacePermission } from '../../common/access-level';
import { Connector } from '../connector';
import { fakeConnector } from './fake-connector';

export interface OpaqueNode {
    id: string;
    parentId: string;
    name: string;
    isFolder: boolean;
    permission?: PlacePermission;
}

/** Matches an unscoped scope root, so a component starting at '' lists these directly. */
export const OPAQUE_ROOT_ID = '';

/**
 * A connector whose ids carry no hierarchy and whose siblings may share a name — the two
 * things S3 cannot express, and the only way to test that the view never infers identity
 * from a key. Everything not related to browsing keeps the plain spy behaviour.
 */
export function opaqueConnector(nodes: OpaqueNode[]): MockedObject<Connector> {
    return applyOpaqueNodes(fakeConnector(), nodes);
}

/** Applies an opaque node set onto an existing fake, so a spec can reuse its TestBed. */
export function applyOpaqueNodes(fake: MockedObject<Connector>, nodes: OpaqueNode[]): MockedObject<Connector> {
    const item = (n: OpaqueNode): ExplorerItem => ({
        id: n.id,
        parentId: n.parentId,
        name: n.name,
        displayPath: n.name,
        isFolder: n.isFolder,
        extension: n.isFolder ? '' : (n.name.split('.').pop() ?? ''),
        permission: n.permission,
    });

    fake.listItems.mockImplementation((_sd: unknown, parentId: string, opts?: {
        foldersOnly?: boolean;
    }) => of({
        rows: nodes
            .filter(n => n.parentId === parentId)
            .filter(n => !opts?.foldersOnly || n.isFolder)
            .map(item),
        folderPermission: nodes.find(n => n.id === parentId)?.permission,
    }));

    fake.ancestors.mockImplementation((_sd: unknown, folderId: string) => {
        const chain: ExplorerItem[] = [];
        let current = nodes.find(n => n.id === folderId);
        while (current) {
            chain.unshift(item(current));
            const parent: OpaqueNode | undefined = nodes.find(n => n.id === current!.parentId);
            current = parent;
        }
        chain.unshift({
            id: OPAQUE_ROOT_ID, parentId: '', name: 'root',
            displayPath: '', isFolder: true, extension: '', permission: undefined,
        });
        return of(chain);
    });

    return fake;
}
