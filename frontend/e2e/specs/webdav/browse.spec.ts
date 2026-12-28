import { test, expect } from '../../fixtures/extension';
import type { Page } from '@playwright/test';
import { openExtensionPage, closeExtraPages } from '../../helpers/service-worker';
import { resetExtensionStorage } from '../../helpers/extension-storage';
import { makeBaselineStorage } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { openFileRowKebab } from '../../helpers/explorer';
import { VIEWS } from '../../helpers/explorer-views';
import { makeWebDavSeed } from '../../helpers/webdav-seed';
import { MUTATING_VERBS } from '../../helpers/webdav-stub';

/**
 * No `?features=WEBDAV` here, and none needed even with the flag off: the
 * connector is registered unconditionally, so a seeded connection browses whatever the
 * flag says. Only the Connect button is gated by it.
 */
test.describe('browsing a WebDAV connection', () => {
    const seed = makeWebDavSeed();

    test.beforeEach(async ({ context, webdav }) => {
        webdav.state.entries = [
            { path: 'docs/', isFolder: true },
            { path: 'docs/report.pdf', isFolder: false, size: 34567 },
            { path: 'notes.txt', isFolder: false, size: 12 },
        ];
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...seed.storage });
        await closeExtraPages(context);
    });

    const open = (context: Parameters<typeof openExtensionPage>[0], id: string) =>
        openExtensionPage(context, id, `#/s3-explorer?open=${seed.id}`);

    for (const view of VIEWS) {
        test(`lists the root in the ${view.name} view`, async ({ context, extensionId }) => {
            const page = await open(context, extensionId);
            await view.activate(page);

            await expect(page.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
            await expect(page.locator(view.nameCell('notes.txt'))).toBeVisible();
        });

        // The regression guard for the mapListing prefix bug: passing a trailing-slashed
        // id yields a base of 'docs//' and every name loses its first character.
        test(`names a subfolder row in full in the ${view.name} view`, async ({ context, extensionId }) => {
            const page = await open(context, extensionId);
            await view.activate(page);
            await expect(page.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });

            await view.openFolder(page, 'docs');

            await expect(page.locator(view.childCell('docs', 'report.pdf'))).toBeVisible();
            await expect(page.locator(view.childCell('docs', 'eport.pdf'))).toHaveCount(0);
        });
    }

    /**
     * The guard for the read-only seam, and it has to be written carefully.
     *
     * Upload and New folder are never ABSENT — explorer-actions greys a control the caller
     * lacks rights for rather than hiding it — so the assertion is that they are disabled.
     * And it has to run in the tree-table, which is the default view and the one where an
     * unstamped row would leave them enabled.
     */
    test('offers its writes, in either view', async ({ context, extensionId, webdav }) => {
        const page = await open(context, extensionId);

        for (const view of VIEWS) {
            await view.activate(page);
            await expect(page.locator(view.nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });

            await expectWriteControls(page, view.name, 'enabled');
        }

        // Offering them is not the same as using them: browsing must still send nothing
        // that changes the server, whatever the buttons look like.
        expect(webdav.requests.filter(r => MUTATING_VERBS.includes(r.method))).toEqual([]);
    });

    /**
     * The read-only assertions this file used to make about the CONNECTOR, now made about
     * a CONNECTION. They did not stop being worth making when the writes landed — what
     * changed is where read-only-ness comes from: the connector's constant became the
     * connection's own ceiling, which BucketSelectorComponent.ceiling() puts on the scope
     * and every row is stamped from.
     *
     * Still the tree-table as well as the two-pane, because that is the default view and
     * the one where an unstamped row leaves these controls enabled.
     */
    test('offers no writes on a connection limited to read', async ({ context, extensionId }) => {
        const limited = makeWebDavSeed('e2e read-only', 'READ');
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...limited.storage });
        await closeExtraPages(context);
        const page = await openExtensionPage(
            context, extensionId, `#/s3-explorer?open=${limited.id}`);

        for (const view of VIEWS) {
            await view.activate(page);
            await expect(page.locator(view.nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });

            await expectWriteControls(page, view.name, 'disabled');
        }
    });

    test('shows what the server said about a file', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });

        // The kebab sits at reduced opacity until hovered; the helper hovers first,
        // as a mouse user would.
        await openFileRowKebab(page, 'notes.txt');
        await page.getByText('Properties').click();

        // The summary reads the server's getlastmodified and getcontentlength; WebDAV
        // describes a file and changes nothing, so the dialog offers no editor and no Save.
        await expect(page.getByTestId('properties-modified')).toBeVisible();
        await expect.soft(page.getByTestId('properties-size')).toBeVisible();
        await expect.soft(page.getByTestId('properties-read-only')).toBeVisible();
        await expect.soft(page.getByTestId('properties-save')).toHaveCount(0);
    });
});

/**
 * Disabled, not absent — and asserted softly so one run reports every offender.
 *
 * The `button` suffix is load-bearing: the testids sit on the hosts (<app-upload-button>,
 * <p-button>), and Playwright reads a non-native element carrying no aria-disabled as
 * ENABLED, so asserting on the host would fail against a correctly greyed control. The
 * other read-only specs drill in the same way.
 *
 * Not every control is rendered in every view, so an absent one is skipped; the tally
 * assertion is what stops that skip from making the whole check vacuous when a selector
 * is renamed out from under it.
 */
async function expectWriteControls(page: Page, view: string,
                                   state: 'enabled' | 'disabled'): Promise<void> {
    let checked = 0;
    for (const control of [sel.feActionUpload, sel.feActionCreateFolder, sel.feActionPaste]) {
        const button = page.locator(`${control} button`);
        if (await button.count() === 0) {
            continue;
        }
        const because = `${control} must be ${state} in the ${view} view`;
        if (state === 'disabled') {
            checked++;
            await expect.soft(button.first(), because).toBeDisabled();
        } else if (control !== sel.feActionPaste) {
            // Paste is gated on the clipboard holding something as well as on rights, so
            // an empty clipboard explains it being disabled and only the disabled
            // direction is assertable for it. Not counted here either, or the tally would
            // pass on a control nothing looked at.
            checked++;
            await expect.soft(button.first(), because).toBeEnabled();
        }
    }
    expect(checked, `no write control was asserted at all in the ${view} view`).toBeGreaterThan(0);
}

