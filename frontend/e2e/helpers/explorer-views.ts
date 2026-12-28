import { type Page, expect } from '@playwright/test';
import { sel } from './selectors';
import { expandFolder, openExplorerView } from './explorer';
import { PHONE_VIEWPORT, TABLET_VIEWPORT } from '../fixtures/constants';

export type Viewport = { width: number; height: number };

/**
 * The two interchangeable browsing views, as the layout specs need to address them.
 *
 * The duplication these specs run against is not incidental: the tree-table is a
 * p-treeTable with scrollHeight="flex", the two-pane is a p-table + .p-virtualscroller inside
 * a p-splitter. Different DOM, different clip boxes, different scroll containers — a
 * geometry fix for one has repeatedly not fixed the other. Do not collapse the loops.
 */
export type View = {
    name: 'tree-table' | 'two-pane';
    /** Switch into the view once a connection is open. */
    activate: (page: Page) => Promise<void>;
    /** Host element the view's scrolling list lives under. */
    host: string;
    /** The row's name cell, by file name. */
    nameCell: (name: string) => string;
    /**
     * Reveal a folder's contents. The two views do not share a gesture: the tree-table
     * expands in place through its toggler and binds no dblclick anywhere, while the
     * two-pane navigates into the folder on a double click.
     */
    openFolder: (page: Page, name: string) => Promise<void>;
    /**
     * A row INSIDE a folder that openFolder has just revealed. The two views address it
     * differently and there is no collapsing them: the tree-table expands in place, so its
     * testid carries the full display path, while the two-pane navigates into the folder,
     * so its rows are named by basename alone.
     */
    childCell: (parent: string, name: string) => string;
    /**
     * A real listing row, by prefix. No empty-bucket message row matches, so this
     * is a readiness gate for either virtual scroller.
     */
    readyRow: string;
    /**
     * Narrow viewport the layout specs exercise the view at. For the two-pane it is
     * also the fresh-open floor: below 768px the shell starts on the tree-table, so
     * the toggle that activates the view is unreachable.
     */
    narrow: Viewport;
};

export const VIEWS: View[] = [
    {
        name: 'tree-table',
        activate: async () => { /* the view the baseline storage pins */ },
        host: 'app-s3-explorer',
        nameCell: sel.explorerRowName,
        openFolder: (page, name) => expandFolder(page, name),
        childCell: (parent, name) => sel.explorerRowName(`${parent}/${name}`),
        readyRow: 'tr[data-testid^="explorer-row-"]',
        narrow: PHONE_VIEWPORT,
    },
    {
        name: 'two-pane',
        activate: openExplorerView,
        host: 'app-file-list',
        nameCell: sel.feRowName,
        openFolder: (page, name) => page.locator(sel.feRow(name)).dblclick(),
        childCell: (_parent, name) => sel.feRowName(name),
        readyRow: 'tr[data-testid^="file-row-"]',
        narrow: TABLET_VIEWPORT,
    },
];

/**
 * Viewport is set BEFORE opening: these specs assert *initial* layout at that width,
 * and opening first then resizing is a different property.
 */
export async function openViewAt(
    page: Page,
    openSeeded: () => Promise<unknown>,
    view: View,
    viewport: Viewport,
    readyLocator: string,
): Promise<void> {
    await page.setViewportSize(viewport);
    await openSeeded();
    await view.activate(page);
    await expect(page.locator(readyLocator)).toBeVisible({ timeout: 15_000 });
}
