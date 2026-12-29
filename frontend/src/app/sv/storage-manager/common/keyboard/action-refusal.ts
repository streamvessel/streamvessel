import { ConnectionScope, scopeRoot } from '../connection-scope';
import { ExplorerItem, parentOf } from '../explorer-item';
import { canWrite, denialReason, weakestPermissionAt } from '../access-level';
import { renameRefusal } from '../rename-refusal';
import { ARCHIVE_READ_ONLY, isArchivePath } from '../archive/archive-path';
import { CONNECTION_TYPES } from '../../connectors/connection-types';
import type { ConnectionConnectorId } from '../../connectors/connector-id';
import {
    ACTION_CAPABILITIES, EffectiveCapabilities, effectiveCapabilities, inPlace, ItemCapabilities, writableInto,
} from '../../connectors/capabilities';
import type { Connector } from '../../connectors/connector';
import type { ClipboardContents } from '../../file-actions/clipboard/explorer-clipboard.service';
import { ActionRow, Destination } from './action-target';
import { CommandAction, commandShortcut } from './shortcuts';

export interface ActionFacts {
    scope: ConnectionScope | null;
    /** The connector's capabilities, narrowed by every row's own. */
    caps: EffectiveCapabilities;
    /** The connector's own capabilities, which Paste answers to whatever rows are selected. */
    connectorCaps: EffectiveCapabilities;
    /** The connector has a delete past its trash (`Connector.deleteForGood`). */
    deletesForGood: boolean;
    held: ClipboardContents | null;
    destination: Destination;
}

/** Why `items` cannot be cut or deleted, or '' when they can. */
export function changeDenial(items: readonly ExplorerItem[], scope: ConnectionScope | null): string {
    return denialReason(weakestPermissionAt(items, scope?.permission),
        { name: 'the selected items', unchangeable: 'anything' });
}

export function rowCaps(connector: Pick<Connector, 'capabilities' | 'itemCapabilities'>,
                        items: readonly ExplorerItem[]): EffectiveCapabilities {
    const caps = effectiveCapabilities(connector.capabilities(), {});
    for (const item of items) {
        const own = connector.itemCapabilities(item);
        for (const key of ACTION_CAPABILITIES) {
            caps[key] = caps[key] && (own[key] ?? true);
        }
        if (own.share === false) { caps.share = 'none'; }
    }
    return caps;
}

/** What a location toolbar shows in one folder: `caps` there, and whether it takes writes at all. */
export interface PlaceCaps {
    caps: EffectiveCapabilities;
    writable: boolean;
}

/**
 * Whether Upload, New folder and Paste belong in a place at all. Greyed where the level refuses
 * them (a grant could change that); left out where nothing could: a place that takes no writes (an
 * archive's), or a never-writing connector whose level allows them (Zoom's rows are FULL so they
 * can be trashed). GitHub's rows are READ, so its controls stay greyed, with `readOnlyReasonAt`'s
 * reason rather than the level's: no grant makes GitHub writable here.
 */
export function writeControlsShown(place: PlaceCaps, connector: Pick<Connector, 'capabilities'> | undefined,
                                   levelAllowsWrite: boolean): boolean {
    return place.writable && !(levelAllowsWrite && connectorNeverWrites(connector));
}

/**
 * A connector that takes no writes anywhere, whatever the level (Zoom, Webex, GitHub). Its folders
 * change only at the source, so an empty one offers Refresh rather than an upload or a reason.
 */
export function connectorNeverWrites(connector: Pick<Connector, 'capabilities'> | undefined): boolean {
    return connector?.capabilities().write === false;
}

/**
 * Why nothing can ever be written into `folderId`, whatever the level, or '' where a write could
 * land: a connector that never writes (Zoom, Webex, GitHub), or a place that takes none (an
 * archive's folders). No grant changes either, so the refusals give this before the level's reason.
 */
export function readOnlyReasonAt(
    connector: Pick<Connector, 'capabilities' | 'itemCapabilities' | 'readOnlyPlace'> | undefined,
    scope: ConnectionScope | null, folderId: string,
): string {
    if (!connector) { return ''; }
    if (connectorNeverWrites(connector)) {
        const label = CONNECTION_TYPES[scope?.connector as ConnectionConnectorId]?.label;
        return label ? `This ${label} connection is read-only. Make changes in ${label} itself.`
            : connector.readOnlyPlace ?? 'This connection is read-only.';
    }
    const own = connector.itemCapabilities({
        id: folderId, parentId: parentOf(folderId), name: '', displayPath: '', isFolder: true, extension: '',
    });
    if (writableInto(own)) { return ''; }
    return isArchivePath(folderId) ? ARCHIVE_READ_ONLY : 'This folder is read-only.';
}

/**
 * The folder's own capabilities, asked of the connector as an item, folded into the toolbar's.
 * Both views use it for the folder their location actions target, so a place that takes no writes
 * (an archive's) hides them the same way in each, without either testing the id itself. Without a
 * connector (no scope yet) `caps` stand as they are.
 *
 * Memoised on its inputs: a narrowed `caps` is a new object, which a template binding would
 * otherwise see change on every check.
 */
export function placeCapsMemo(): (connector: Pick<Connector, 'itemCapabilities'> | undefined,
                                  caps: EffectiveCapabilities, folderId: string) => PlaceCaps {
    let last: { connector: unknown; caps: EffectiveCapabilities; folderId: string; result: PlaceCaps } | undefined;
    return (connector, caps, folderId) => {
        if (last && last.connector === connector && last.caps === caps && last.folderId === folderId) {
            return last.result;
        }
        const own: ItemCapabilities = connector?.itemCapabilities({
            id: folderId, parentId: parentOf(folderId), name: '', displayPath: '', isFolder: true, extension: '',
        }) ?? {};
        last = { connector, caps, folderId, result: { caps: inPlace(caps, own), writable: writableInto(own) } };
        return last.result;
    };
}

/** Null when `action` can run on `rows`; otherwise why not, or '' to refuse without a message. */
export function actionRefusal(action: CommandAction, rows: readonly ActionRow[], facts: ActionFacts): string | null {
    const text = commandShortcut(action).refusals;
    const scope = facts.scope;
    if (!scope?.rootId) {
        return action === 'search' ? text.noScope : '';
    }
    const caps = facts.caps;
    const items = rows.map(row => row.item);
    const root = items.some(item => item.id === scopeRoot(scope));
    const destination = facts.destination;
    const destinationDenial = canWrite(destination.level) ? '' : denialReason(destination.level, { name: destination.name });
    switch (action) {
        case 'selectAll':
        case 'help':
        case 'focusPane':
        case 'refresh':
        case 'newConnection':
            return null;
        case 'search':
            return caps.search === 'none' ? text.unavailable : null;
        case 'newFolder':
        case 'upload':
            return destination.readOnlyReason || destinationDenial || null;
        case 'download':
            return caps.download ? null : text.unavailable;
        case 'paste': {
            const refused = destination.readOnlyReason || destinationDenial;
            if (refused) { return refused; }
            if (!facts.held) { return text.empty; }
            return (facts.held.action === 'copy' ? facts.connectorCaps.copy : facts.connectorCaps.move)
                ? null : text.unavailable;
        }
        case 'copy':
        case 'copyToPane':
            if (!caps.copy) { return text.unavailable; }
            return root ? text.root : null;
        case 'cut':
        case 'moveToPane':
            if (!caps.move) { return text.unavailable; }
            return root ? text.root : changeDenial(items, scope) || null;
        case 'delete':
        case 'deleteForGood':
            if (!caps.delete || (action === 'deleteForGood' && !facts.deletesForGood)) { return text.unavailable; }
            return root ? text.root : changeDenial(items, scope) || null;
        case 'rename':
            if (!caps.rename) { return text.unavailable; }
            if (rows.length !== 1) { return text.count; }
            return renameRefusal(scope, items[0], rows[0].parentPermission, { name: 'the selected item' }) || null;
        case 'properties':
            if (!caps.properties) { return text.unavailable; }
            if (rows.length !== 1) { return text.count; }
            return items[0].isFolder ? text.files : null;
    }
}
