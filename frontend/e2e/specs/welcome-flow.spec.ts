import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/extension';
import { resetExtensionStorage, setExtensionStorage } from '../helpers/extension-storage';
import { closeExtraPages, openExtensionPage } from '../helpers/service-worker';
import { sel } from '../helpers/selectors';

test.describe('Welcome flow guard (extension mode)', () => {
    test.beforeEach(async ({ context }) => {
        // Wipe storage so each test starts with zero connections, regardless of
        // S3C_* keys left over from earlier tests, and without the baseline's
        // onboarding_welcome_shown: firstRunGuard sends home to /welcome only
        // while that key is unset, which the home test depends on.
        await resetExtensionStorage(context, {});
        // Close stale pages from prior tests.
        await closeExtraPages(context);
    });

    test('/welcome renders the welcome hero when no connections exist', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, '#/welcome');

        await expect(page.locator(sel.providerTileMinio)).toBeVisible();
        expect(page.url()).toMatch(/#\/welcome(?:$|\?)/);
    });

    test('/welcome redirects to /s3-connections when at least one connection exists', async ({ context, extensionId }) => {
        const connectionId = randomUUID();
        await setExtensionStorage(context, {
            [`S3C_${connectionId}`]: {
                connectionId,
                connectionName: 'welcome-guard-e2e',
                type: 'local',
                accessKey: 'fake-access-key',
                secretKey: 'fake-secret-key',
                // Intentionally unreachable — the guard only reads list length;
                // it never opens an HTTP connection.
                serviceEndpoint: 'http://127.0.0.1:65535',
                region: 'us-east-1',
                pathStyle: true,
                bucketList: '',
                assumeRole: false,
            },
        });

        const page = await openExtensionPage(context, extensionId, '#/welcome');

        // Guard returns a UrlTree — Angular swaps the hash to /s3-connections.
        await page.waitForURL(/#\/s3-connections(?:$|\?)/);
        await expect(page.locator(sel.addConnectionButton)).toBeVisible();
        // The welcome page never rendered.
        await expect(page.locator(sel.welcomeKindWebdav)).toHaveCount(0);
    });

    // An install opens the page on its own; closing it is not an answer, so the app's home
    // (what the toolbar icon opens) shows it again until something on it is pressed.
    test('home shows the welcome page until a provider tile is pressed, which opens the dialog on it', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId);
        await page.waitForURL(/#\/welcome(?:$|\?)/);

        await page.locator(sel.providerTileMinio).click();

        // S3 is said already, so the picker asks only where to save it.
        await expect(page.locator(sel.addType('s3'))).toHaveCount(0);
        await page.locator(sel.chooseDeviceConnection).click();
        await expect(page.locator(`${sel.providerTileMinio}[aria-pressed="true"]`)).toBeVisible();
        await page.close();

        const again = await openExtensionPage(context, extensionId);
        await expect(again.locator(sel.addConnectionButton)).toBeVisible();
        expect(again.url()).not.toContain('welcome');
    });

    test('a WebDAV server tile opens the WebDAV dialog without asking the type', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, '#/welcome');

        await page.locator(sel.welcomeKindWebdav).click();
        await page.locator('[data-testid="provider-tile-nextcloud"]').click();

        await expect(page.locator(sel.webdavTest)).toBeVisible();
        await expect(page.locator(sel.addType('s3'))).toHaveCount(0);
    });
});
