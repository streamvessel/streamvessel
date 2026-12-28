import { ConnectionScope } from "../../common/connection-scope";
import { PlacePermission } from "../../common/access-level";
import { ExplorerItem } from "../../common/explorer-item";

export interface ObjectViewEvent {
    storageDescriptor: ConnectionScope,
    key: string,
    mode: ('byExtension' | 'properties')
    extension: string;
    edit?: boolean;
    /** The object's own level. Absent falls back to the connection maximum. */
    permission?: PlacePermission;
    /** Set when what is shown is not the stored object itself — a .gz shown decompressed — so it
     *  can never be saved back, whatever the level. Shown as the reason in place of the level's. */
    readOnlyReason?: string;
    /** The reason is the place's own (`Connector.readOnlyPlace`): the chip says it, and the editor
     *  shows no banner for it. */
    readOnlyPlace?: boolean;
    /** The stored object's size in bytes, from the listing. Absent when the caller had no row. */
    size?: number;
    /** The file's own name, as the listing shows it. */
    name?: string;
    lastModified?: string;
    /** The row the file was opened from, which a save publishes with its new size and time. */
    item?: ExplorerItem;
    /** The listing's id for the folder the file sits in, which a save tells to list it again. */
    parentId?: string;
    /** Set when the type is unknown and its first bytes were not read, so the editor checks what
     *  it loads and will not edit a binary file. A known text type is not checked: a `.log`
     *  padded with NULs is still a log. */
    checkLoaded?: boolean;
}
