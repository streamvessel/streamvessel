import { Observable, Subscription } from 'rxjs';
import { FolderPage } from '../connectors/connector';
import { ExplorerItem } from './explorer-item';
import { PlacePermission } from './access-level';

/**
 * Pages in a row that may come back empty (a folders-only page of a folder full of files) before
 * the pager stops looking and waits to be asked again. Without a stop, a folder of a million files
 * and no sub-folders would be walked to its end just to find there is nothing to show.
 */
export const MAX_EMPTY_PAGES = 10;

/** One step of a paged folder: the rows it adds to what is already on screen. */
export interface FolderPageStep {
    /** True for the first page, which replaces whatever was on screen. */
    first: boolean;
    rows: ExplorerItem[];
    /** The first page's answer for the folder itself; undefined on later steps. */
    folderPermission?: PlacePermission | null;
    /** Nothing more to show: every page has been shown. */
    complete: boolean;
}

/**
 * Shows a folder a page at a time, always one page ahead: the first page is shown,
 * the second is fetched straight away and held back, and each `more$` shows the held page at once
 * and fetches the next to hold in its place. So scrolling to the end never waits on the network
 * unless the user outruns it, and no more than one unseen page is ever loaded.
 *
 * `loadPage` is one request per call. A `more$` that arrives while the held page is still loading is
 * remembered and served when it lands. Unsubscribing cancels the page in flight.
 *
 * `removed$` names rows that left the folder since it was listed (a move, a delete). A page
 * fetched ahead may still hold them, so they are kept out of every later page. A finished
 * listing ignores it.
 */
export function pagedFolder(loadPage: (token?: string) => Observable<FolderPage>,
                            more$: Observable<unknown>,
                            removed$?: Observable<string>): Observable<FolderPageStep> {
    return new Observable<FolderPageStep>(subscriber => {
        const subscriptions = new Subscription();
        let reserve: ExplorerItem[] = [];
        let reserveToken: string | undefined;
        let fetching = false;
        let wanted = false;
        let started = false;

        const complete = () => !fetching && reserve.length === 0 && reserveToken === undefined;
        const gone = new Set<string>();
        // Whether the last page named another. Set before the first step is emitted, so removals
        // made while it is shown already count.
        let pagesAhead = false;
        const present = (rows: ExplorerItem[]) => gone.size ? rows.filter(row => !gone.has(row.id)) : rows;

        const hold = (token: string, emptyRun = 0) => {
            fetching = true;
            subscriptions.add(loadPage(token).subscribe({
                next: page => {
                    const rows = present(page.rows);
                    reserve = reserve.concat(rows);
                    reserveToken = page.nextToken;
                    pagesAhead = page.nextToken !== undefined;
                    if (rows.length === 0 && page.nextToken && emptyRun + 1 < MAX_EMPTY_PAGES) {
                        hold(page.nextToken, emptyRun + 1);
                        return;
                    }
                    fetching = false;
                    if (wanted && reserve.length > 0) {
                        reveal();
                    } else {
                        wanted = false;
                        // Nothing to add, but a last page that came back empty ends the folder.
                        if (complete()) {
                            subscriber.next({ first: false, rows: [], complete: true });
                        }
                    }
                },
                error: error => subscriber.error(error),
            }));
        };

        const reveal = () => {
            if (complete()) {
                return;
            }
            if (fetching) {
                wanted = true;
                return;
            }
            const rows = present(reserve);
            const token = reserveToken;
            reserve = [];
            reserveToken = undefined;
            // Nothing held (the walk stopped on empty pages): this ask is served by the page it starts.
            wanted = rows.length === 0;
            if (token !== undefined) {
                hold(token);
            }
            if (rows.length > 0 || token === undefined) {
                subscriber.next({ first: false, rows, complete: complete() });
            }
        };

        // Subscribed before the first page: a connector may answer it synchronously.
        if (removed$) {
            subscriptions.add(removed$.subscribe(id => {
                if (!started || (!pagesAhead && complete())) { return; }
                gone.add(id);
                // Held rows are filtered as they are shown; the last page is checked now, since
                // it may hold nothing but rows that have left.
                if (pagesAhead) { return; }
                reserve = present(reserve);
                if (complete()) {
                    subscriber.next({ first: false, rows: [], complete: true });
                }
            }));
        }

        subscriptions.add(loadPage(undefined).subscribe({
            next: page => {
                started = true;
                pagesAhead = page.nextToken !== undefined;
                subscriber.next({
                    first: true,
                    rows: page.rows,
                    folderPermission: page.folderPermission,
                    complete: page.nextToken === undefined,
                });
                // After the first step, since a connector may answer the next synchronously.
                if (page.nextToken !== undefined) {
                    // A first page with nothing to show reveals the next as soon as it lands.
                    wanted = page.rows.length === 0;
                    hold(page.nextToken);
                }
            },
            error: error => subscriber.error(error),
            // Otherwise the listing never ends, and neither does any spinner waiting on it.
            complete: () => {
                if (!started) {
                    subscriber.error(new Error('The folder listing ended without an answer'));
                }
            },
        }));

        subscriptions.add(more$.subscribe(() => {
            if (started) { reveal(); }
        }));

        return () => subscriptions.unsubscribe();
    });
}
