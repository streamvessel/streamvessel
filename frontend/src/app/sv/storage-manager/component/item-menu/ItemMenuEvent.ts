import { ConnectionScope } from "../../common/connection-scope";
import { ExplorerItem } from "../../common/explorer-item";
import { PlacePermission } from "../../common/access-level";
import { ItemMenuEventAction } from "./item-menu-action.service";

/** The actions a view runs on its selection itself; the menu runs Download and Send itself. */
export type SelectionMenuAction = 'share' | 'copy' | 'cut' | 'delete';

/**
 * A view's selection, for a menu opened on one of its rows. When the row is one of
 * several selected, the menu acts on all of them, as the toolbar and the keys do.
 */
export interface SelectionMenu {
    /** Everything selected, the menu's own row among it. */
    items: readonly ExplorerItem[];
    /** One runner per action the view offers for a selection; an absent one is not shown. Each
     *  is handed `items`, the rows the entry's label counted, not whatever is selected later. */
    run: Partial<Record<SelectionMenuAction, (items: readonly ExplorerItem[]) => void>>;
    /** Why the selection may not be removed, or empty: Cut and Delete grey with it. */
    deleteDenied?: string;
}

export interface ItemMenuEvent {
    storageDescriptor: ConnectionScope;
    browserEvent: Event;
    item: ExplorerItem;
    /** The level held in the folder the item sits in. Absent is unknown: the connection maximum. */
    parentPermission?: PlacePermission | null;
    excludeActions?: ItemMenuEventAction[];
    selection?: SelectionMenu;
    /**
     * The listing the item sits in, in the order on screen, so the menu's View opens the
     * viewer with Next and Previous exactly as a double-click or Enter does. A function: it is
     * read only when View or Edit is picked, not on every menu open.
     */
    siblings?: () => readonly ExplorerItem[];
}
