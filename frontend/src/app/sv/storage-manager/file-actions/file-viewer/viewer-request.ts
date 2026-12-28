import type { ConnectionScope } from '../../common/connection-scope';
import { toRelativeKey } from '../../common/connection-scope';
import type { ExplorerItem } from '../../common/explorer-item';
import type { Connector } from '../../connectors/connector';
import { archiveDisplayPath, archiveNameOf } from '../../common/archive/archive-path';
import { canWrite, denialReason, permissionAt } from '../../common/access-level';
import { effectiveCapabilities } from '../../connectors/capabilities';
import { ObjectViewEvent } from './ObjectViewEvent';

/**
 * What a view opens: the folder's viewable files in the order on screen, and the one to show.
 * Next and Previous walk `items`; a caller with no listing passes the one item.
 */
export interface ViewerRequest {
    storageDescriptor: ConnectionScope;
    items: readonly ExplorerItem[];
    index: number;
    /** Opens the first file for editing. Applies to that file only, never to the next one. */
    edit?: boolean;
}

/**
 * The files of a listing that Next and Previous may land on: folders and the archives that
 * open as folders are places, not files to view, and a row whose View the connector withdraws
 * is not one to land on either. Keeps `item` itself whatever it is, so the index the caller
 * gets back always points at it.
 */
export function viewableSiblings(connector: Connector, siblings: readonly ExplorerItem[] | undefined,
                                 item: ExplorerItem): { items: ExplorerItem[]; index: number } {
    const items = (siblings ?? []).filter(row => row.id === item.id
        || (!row.isFolder && connector.openAsFolder?.(row) === undefined
            && connector.itemCapabilities(row).view !== false));
    const index = items.findIndex(row => row.id === item.id);
    return index < 0 ? { items: [item], index: 0 } : { items, index };
}

/** The event a viewer is opened with for one item: what the menu's View has always sent. */
export function viewEventFor(connector: Connector, storageDescriptor: ConnectionScope, item: ExplorerItem,
                             edit = false): ObjectViewEvent {
    const own = connector.itemCapabilities(item);
    // Asked of the connector, not read off the id: a WebDAV folder may be named `a.zip!`.
    const archive = own.write === false ? archiveNameOf(item.id) : undefined;
    const shown = connector.viewAs?.(item);
    return shown
        // What is shown is not the stored object, so nothing may be saved over it. No size: the
        // archive's own says nothing of what it expands to, so the editor reads no more than its
        // guard allows.
        ? { storageDescriptor, key: shown.id, extension: shown.extension, mode: 'byExtension', name: item.name,
            readOnlyReason: `Shown decompressed from ${item.name}, so it can't be edited here` }
        : { storageDescriptor, key: item.id, extension: item.extension, mode: 'byExtension', name: item.name,
            size: item.size, lastModified: item.lastModified, parentId: item.parentId, item,
            permission: item.permission, ...(edit ? { edit: true } : {}),
            // Read-only for where it is, not for a missing right, so it says that instead.
            ...(connector.readOnlyPlace ? { readOnlyReason: connector.readOnlyPlace, readOnlyPlace: true }
                : archive ? { readOnlyReason: `Inside ${archive} · read-only` }
                // Withdrawn editing beats the row's level: Zoom stamps FULL so its rows can be
                // trashed, not edited.
                : effectiveCapabilities(connector.capabilities(), own).editText === false
                    ? { readOnlyReason: 'This file can\'t be edited here' } : {}) };
}

/**
 * The item's path for a person to read: scope-relative, with an archive's `!/` id syntax shown
 * as a step into it (`bundle.zip › etl/job.py`).
 */
export function viewerPathLabel(storageDescriptor: ConnectionScope, item: ExplorerItem): string {
    return archiveDisplayPath(item.displayPath || toRelativeKey(storageDescriptor, item.id));
}

/** Whether what the event shows may be saved back: never for a stand-in, else by the level held. */
export function canEditShown(event: ObjectViewEvent | null | undefined): boolean {
    if (!event || event.readOnlyReason) { return false; }
    return canWrite(permissionAt(event.permission, event.storageDescriptor?.permission));
}

/**
 * Why what the event shows cannot be saved back. Empty when the level withholds nothing, so a
 * file opened for viewing on a writable connection says nothing about access.
 */
export function editDenial(event: ObjectViewEvent | null | undefined): string {
    if (!event) { return ''; }
    if (event.readOnlyReason) { return event.readOnlyReason; }
    return denialReason(permissionAt(event.permission, event.storageDescriptor?.permission),
        { name: 'this file', verb: 'view', needs: ['write'] });
}
