import type { MockedObject } from 'vitest';
import { map, of } from 'rxjs';
import { spyObj } from '../../../../../testing/spy-obj';
import { Connector, PageOptions } from '../connector';
import { ConnectorCapabilities } from '../capabilities';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem, parentOf, rowFor } from '../../common/explorer-item';

export const CONNECTOR_METHODS = [
    'listRoots', 'createRoot', 'capabilities', 'itemCapabilities', 'openAsFolder', 'viewAs', 'list', 'listItems', 'listItemsPage', 'item', 'ancestors', 'locationAddresses', 'listPaged', 'createFolder',
    'delete', 'deletePrefix', 'rename', 'moveFolder', 'restore', 'copy', 'sameBucket', 'upload', 'uploadConcurrency', 'uploadsQueued', 'copiesQueued', 'removeEmptiedFolders', 'releaseBatch', 'releaseAll',
    'downloadStream', 'mediaUrl', 'streamingUrl', 'tabUrl', 'saveUrl', 'signsLinks', 'readHead', 'readRange', 'uploadParts', 'saveFromUrl', 'holds', 'trashTakes', 'showInFolder', 'openWithDefault', 'pinFolder', 'isPinnedRoot', 'unpinRoot', 'watchFolder', 'dragOut', 'readFile', 'relativeRoot', 'writeFile',
    'diagnoseBrowserRead', 'allowBrowserRead', 'applyCorsRule',
    'getProperties', 'setProperties', 'share', 'shareBatch',
    'listUnfinishedUploads', 'measureUnfinishedUpload', 'abortMultipartUpload',
    'checkExposure', 'measureBucketChunk', 'readBucketMetrics',
    'readVersioning', 'listVersions', 'restoreVersion', 'readVersion', 'versionStream', 'versionLink',
    'versionHead', 'versionProperties', 'readVersioningFacts', 'deleteVersion',
] as const;

/** Connector members that are data, not methods: a spy leaves them unset, which is their default. */
type CONNECTOR_PROPERTIES = 'readOnlyPlace' | 'trashName';

/**
 * Adding a method to Connector without listing it above is otherwise invisible:
 * the list is not checked against the interface, so the spy silently lacks it and every
 * consumer spec fails at runtime with `x is not a function`. This makes it a compile
 * error that names the missing method.
 */
export const ALL_PORT_METHODS_SPIED: Exclude<keyof Connector, typeof CONNECTOR_METHODS[number] | CONNECTOR_PROPERTIES> extends never ? true : Exclude<keyof Connector, typeof CONNECTOR_METHODS[number] | CONNECTOR_PROPERTIES> = true;

/** Permissive by default so existing specs see the menu and toolbar they saw before. */
export const FAKE_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, editText: true, rename: true, copy: true, move: true,
    delete: true, download: true, properties: true,
    // Off: they change the delete wording and add Restore, which other connectors' specs never see.
    trash: false, export: true, addRoot: true, restore: false,
    history: false,
    share: 'presigned', search: 'client-walk',
    write: true,
    editProperties: true,
    emptyFoldersVanish: true,
    stopFolderDelete: true,
});

export function fakeConnector(overrides: Partial<MockedObject<Connector>> = {}): MockedObject<Connector> {
    const fake = spyObj<Connector>('Connector', CONNECTOR_METHODS);
    fake.listRoots.mockReturnValue(of([]));
    fake.list.mockReturnValue(of([]));
    fake.listItems.mockReturnValue(of({ rows: [] }));
    // A connector that answers each folder in one page, through whatever a spec gave listItems.
    fake.listItemsPage!.mockImplementation((sd: ConnectionScope, id: string, opts?: PageOptions) => opts?.foldersOnly ? fake.listItems(sd, id, { foldersOnly: true }) : fake.listItems(sd, id));
    // Answers from whatever a spec gave listItems for the parent, so a spec that stubs a listing
    // finds its rows through either path.
    fake.item!.mockImplementation((sd: ConnectionScope, id: string) => {
        return fake.listItems(sd, parentOf(id)).pipe(map(listing => rowFor(listing.rows, id)));
    });
    // Mirrors S3Connector.ancestors. An of([]) default short-circuits
    // refuseTransfer, so every guard spec would pass with both rules dead.
    fake.ancestors.mockImplementation((sd: ConnectionScope, folderId: string) => {
        const root = toAbsoluteKey(sd, '');
        const rest = toRelativeKey(sd, folderId).replace(/\/$/, '');
        const chain: ExplorerItem[] = [{
                id: root, parentId: '', name: sd.rootId, displayPath: '', isFolder: true, extension: '',
                permission: undefined,
            }];
        let acc = root;
        for (const name of rest === '' ? [] : rest.split('/')) {
            const parentId = acc;
            acc = `${acc}${name}/`;
            chain.push({
                id: acc, parentId, name,
                displayPath: toRelativeKey(sd, acc), isFolder: true, extension: '',
                permission: undefined,
            });
        }
        return of(chain);
    });
    fake.listPaged.mockReturnValue(of({ files: [] }));
    // No address: the breadcrumb shows no copy unless a spec gives one.
    fake.locationAddresses!.mockReturnValue(of(undefined));
    fake.capabilities.mockReturnValue(FAKE_CAPABILITIES);
    fake.itemCapabilities.mockReturnValue({});
    // Absent unless a spec gives them: a copy between a connector with both moves in parts, and
    // every other relay spec is about the whole-file path.
    delete fake.readRange;
    delete fake.uploadParts;
    // Absent too: a destination that fetches a link itself is This PC's alone.
    delete fake.saveFromUrl;
    delete fake.holds;
    // Absent too: a folder moved whole by one call is This PC's alone, and every folder spec walks.
    delete fake.moveFolder;
    // Absent too: only Azure keeps a folder its files have left.
    delete fake.removeEmptiedFolders;
    delete fake.trashTakes;
    delete fake.showInFolder;
    delete fake.openWithDefault;
    // Absent too: pins and a folder watch are This PC's alone.
    delete fake.pinFolder;
    delete fake.isPinnedRoot;
    delete fake.unpinRoot;
    delete fake.watchFolder;
    delete fake.dragOut;
    Object.assign(fake, overrides);
    return fake;
}
