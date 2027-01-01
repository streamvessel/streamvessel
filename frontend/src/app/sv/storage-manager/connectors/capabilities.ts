export type ActionCapability =
    'view' | 'editText' | 'rename' | 'copy' | 'move' | 'trash'
    | 'delete' | 'download' | 'export' | 'properties' | 'restore'
    /** A file's older versions: the Version history dialog and an old version opened read-only. */
    | 'history';

/** Runtime companion to ActionCapability: the type erases, and the fold needs the keys. */
export const ACTION_CAPABILITIES: readonly ActionCapability[] = [
    'view', 'editText', 'rename', 'copy', 'move', 'trash',
    'delete', 'download', 'export', 'properties', 'restore', 'history',
];

export type ShareKind = 'presigned' | 'permissions' | 'none';
export type SearchKind = 'native' | 'native-scoped' | 'client-walk' | 'none';

export interface ConnectorCapabilities extends Record<ActionCapability, boolean> {
    addRoot: boolean;
    share: ShareKind;
    search: SearchKind;
    /**
     * Whether this connector can ever create or change what it lists. It is NOT derivable
     * from the action booleans: upload and Create folder are not ActionCapabilities at all
     * (nothing folds them), and `copy: true` on a read-only connector means copying OUT.
     *
     * Read as the connection's permission ceiling. Every gate that falls back to "the
     * connection maximum" — the folder-tree root node, the `..` row, an unresolved
     * destination — sees `undefined` otherwise, and `canWrite(undefined)` is true by
     * deliberate design, so a read-only connector offers Upload, New folder and a drop
     * target on exactly the rows no listing stamps.
     *
     * A row's own level still wins over that ceiling, and Zoom's rows are FULL so they can be
     * trashed. So every write gate also asks `connectorNeverWrites`: the toolbar
     * (`writeControlsShown`), the drop directive, and the New folder, Paste and pane-transfer
     * refusals (`readOnlyReasonAt`, carried as `Destination.readOnlyReason`).
     */
    write: boolean;
    /**
     * Whether `setProperties` can change anything: S3 rewrites metadata by copying an object onto
     * itself, while WebDAV and GitHub only describe a file. The Properties dialog shows a read-only
     * view where this is false rather than editors whose Save is refused.
     */
    editProperties: boolean;
    /**
     * Whether a folder exists only while something sits under it (an S3 prefix, a Git tree).
     * If so, views drop a folder whose every object moved out without a listing. WebDAV and
     * Drive folders stay behind empty.
     */
    emptyFoldersVanish: boolean;
    /** Whether a folder delete runs page by page, so it can stop between pages (`Connector.deletePrefix`). */
    stopFolderDelete: boolean;
    /**
     * Whether two names that differ only in case are one name, as on a Windows disk: `Report.txt`
     * onto `report.txt` is then a conflict, and a rename that changes only case is no conflict.
     * Absent is false: S3 and every other connector tell the two apart.
     */
    caseInsensitiveNames?: boolean;
    /**
     * Whether the views leave out what the system calls hidden unless Show hidden items is on
     * (`HiddenItemsSetting`): This PC's dot-names and Windows' hidden and system items. Absent is
     * false, and the toolbar then offers no such toggle.
     */
    hiddenItems?: boolean;
}

/**
 * Per-item withdrawals. An absent key means "whatever the connector said". `share: false`
 * withdraws every kind of sharing from the item; it can only narrow, never pick a kind.
 *
 * `write: false` withdraws every write INTO the item: on a place (an archive's folders) the
 * views hide Upload, New folder, Import and Paste there rather than grey them, because no level
 * of access would make them work. Read off the folder on screen; a read-only level, which a grant
 * could change, still greys them.
 */
export type ItemCapabilities = Partial<Record<ActionCapability, boolean>> & { share?: false; write?: false };

/** Whether `item`'s own capabilities leave writes into it possible at all. */
export function writableInto(item: ItemCapabilities): boolean {
    return item.write !== false;
}

/** What a place that takes no writes withdraws from everything in it. */
const CHANGES: readonly ActionCapability[] = ['editText', 'rename', 'move', 'trash', 'delete'];

/**
 * The location toolbar's capabilities in a place: `caps`, less every change when the place takes
 * no writes. Only the changes: a folder's other withdrawals (GitHub's folders cannot be viewed or
 * downloaded) are about the folder as an item, not about what sits in it.
 */
export function inPlace(caps: EffectiveCapabilities, place: ItemCapabilities): EffectiveCapabilities {
    if (writableInto(place)) { return caps; }
    const narrowed = { ...caps };
    for (const key of CHANGES) { narrowed[key] = false; }
    return narrowed;
}

/** What consumers read: folded action booleans, plus the two variants unchanged. */
export type EffectiveCapabilities =
    Record<ActionCapability, boolean> & Pick<ConnectorCapabilities, 'share' | 'search'>;

/**
 * Narrowing only: an item may withdraw what the connector offers, never re-enable
 * what it disclaimed. share/search are copied, not folded — `'presigned' && true`
 * is `true`, which would destroy the variant.
 */
export function effectiveCapabilities(
    connector: ConnectorCapabilities,
    item: ItemCapabilities,
): EffectiveCapabilities {
    const folded = {} as Record<ActionCapability, boolean>;
    for (const key of ACTION_CAPABILITIES) {
        folded[key] = connector[key] && (item[key] ?? true);
    }
    return { ...folded, share: item.share === false ? 'none' : connector.share, search: connector.search };
}

/** The default before a scope is known. Permits nothing, so a view renders no gated action. */
export const NO_CAPABILITIES: EffectiveCapabilities = Object.freeze({
    view: false, editText: false, rename: false, copy: false, move: false,
    trash: false, delete: false, download: false, export: false, properties: false,
    restore: false, history: false,
    share: 'none', search: 'none',
});
