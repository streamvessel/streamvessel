/** What a list gives the current-row directive. Rows are the view's own row objects. */
export interface CurrentRowHost<T> {
    /** Rows in display order. Returns a new array whenever the rows or their order change. */
    rows(): readonly T[];
    idOf(row: T): string;
    nameOf(row: T): string;
    /** Leading rows outside the scrolled body, such as the Explorer view's parent row. */
    frozenCount(): number;
    isTicked(row: T): boolean;
    /** Null when the row can be ticked; otherwise why not, or '' to refuse without a message. */
    tickRefusal(row: T): string | null;
    setTicked(row: T, ticked: boolean): void;
    /** A click or a Shift+click range: these rows become the selection, leaving out any that cannot be ticked. */
    replaceTicks(rows: readonly T[]): void;
    hasTicks(): boolean;
    clearTicks(): void;
    /** Enter on a row that is not a tree folder. */
    open(row: T): void;
    up?(): void;
    tree?: CurrentRowTree<T>;
    scrollToIndex(index: number): void;
}

export interface CurrentRowTree<T> {
    isFolder(row: T): boolean;
    isExpanded(row: T): boolean;
    setExpanded(row: T, expanded: boolean): void;
    parentId(row: T): string | null;
}
