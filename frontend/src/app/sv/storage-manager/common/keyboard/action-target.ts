import type { ExplorerItem } from '../explorer-item';
import type { PlacePermission } from '../access-level';
import type { CommandAction } from './shortcuts';
import type { ConnectionScope } from '../connection-scope';

/**
 * Where an action was asked for. Keys write where the keyboard is (the focused tree node, the
 * current row's folder); the menu bar writes where the toolbar does (the folder on screen), since
 * a pointer user may not see where the keyboard is.
 */
export type ActionSource = 'keys' | 'menu';

/** A row an action applies to, with the level held in the folder it sits in. */
export interface ActionRow {
    item: ExplorerItem;
    parentPermission?: PlacePermission | null;
}

/** Where Paste and New folder write. */
export interface Destination {
    id: string;
    /** Already resolved against the connection's maximum. */
    level: PlacePermission | undefined;
    /** The folder as a refusal names it. */
    name: string;
    /** `readOnlyReasonAt`: why nothing is ever written here, whatever the level; '' where it can be. */
    readOnlyReason: string;
}

/** A pane's folder on screen, as somewhere to copy or move into. */
export interface PaneDestination {
    storageDescriptor: ConnectionScope;
    /** Scope-relative folder id, as `pasteInto` takes it. */
    prefix: string;
    /** Already resolved against the connection's maximum. */
    level: PlacePermission | undefined;
    /** Connection name and folder path, as the dialog shows it. */
    label: string;
    /** `readOnlyReasonAt`: why nothing is ever written here, whatever the level; '' where it can be. */
    readOnlyReason: string;
}

/** What one pane gives the key handler. */
export interface ActionTarget {
    /** The ticked rows, else the current row; never the `..` row. */
    rows(): readonly ActionRow[];
    /**
     * The ticked rows alone, which the menu bar acts on, as the toolbar does. The current row is
     * drawn only while its list has keyboard focus, so a menu pick on it would act on a row the
     * user cannot see (with nothing ticked, the first one).
     */
    ticked(): readonly ActionRow[];
    /** Null when the action can run; otherwise why not, or '' to refuse without a message. */
    refusal(action: CommandAction, rows: readonly ActionRow[], from?: ActionSource): string | null;
    run(action: CommandAction, rows: readonly ActionRow[], from?: ActionSource): void;
    /** Where a transfer into this pane would land; null when it cannot take one. */
    destination(): PaneDestination | null;
}
