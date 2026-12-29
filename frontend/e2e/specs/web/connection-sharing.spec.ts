import { test, expect, WebMockBackend } from '../../fixtures/web';
import type { Page } from '@playwright/test';
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';

/** Opens the share dialog on a connection with one bucket and scopes it to a folder there. */
async function openFolderScope(page: Page, mockBackend: WebMockBackend, bucket: string) {
    mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
    // The scope picker reads the connection's buckets; the default mock bucket is not this one.
    mockBackend.setBuckets('c1', [bucket]);
    await page.goto('/s3-connections');

    await page.getByTestId('connection-row-share').click();
    // The scope is chosen, not typed: pick the mode, then the bucket, then the prefix.
    await page.getByTestId('share-scope-mode').getByRole('button', { name: 'A folder' }).click();
    // Scoped to the panel, per e2e/helpers/explorer.ts: PrimeNG keeps a panel alive through
    // its close animation, so an unscoped option locator can match two panels at once.
    const panel = page.locator(sel.dropdownPanel);
    await page.getByTestId('share-bucket').click();
    await expect(panel).toHaveCount(1);
    await panel.getByRole('option', { name: bucket, exact: true }).click();
    await expect(panel).toHaveCount(0);
}

test.describe('connection sharing — owner', () => {

    test('grants access and lists the new share', async ({ page, mockBackend }) => {
        await openFolderScope(page, mockBackend, 'media');
        await page.getByTestId('share-email').fill('bob@acme.io');
        await page.getByTestId('share-prefix').fill('reports/');
        await page.getByTestId('share-submit').click();

        await expect(page.getByTestId('share-row')).toHaveCount(1);
        await expect(page.getByTestId('share-row')).toContainText('bob@acme.io');
        // The wire payload, not the row: the split of `media/reports/` into a bucket and a
        // key prefix happens on the way out and the rendered row would look the same either way.
        expect(mockBackend.shares[0].bucket).toBe('media');
        expect(mockBackend.shares[0].keyPrefix).toBe('reports/');
    });

    test('offers History on a connection\'s first invite when the server says its shares carry it', async ({ page, mockBackend }) => {
        mockBackend.installConfig = {
            dedicated: false, branding: null,
            signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
            features: { sharing: true, shareHistory: true },
        };
        await openFolderScope(page, mockBackend, 'media');
        await page.getByTestId('share-email').fill('bob@acme.io');
        await page.getByRole('button', { name: 'Full', exact: true }).first().click();
        await page.getByTestId('share-history').click();
        // While the list is open it covers the line under the select, so the choice says it itself.
        await expect(page.getByRole('option', { name: /Also delete versions for good/ }))
            .toContainText('Cannot be undone. Each delete shows in Activity.');
        await page.getByRole('option', { name: /Also delete versions for good/ }).click();
        await page.getByTestId('share-prefix').fill('reports/');
        await page.getByTestId('share-submit').click();

        await expect(page.getByTestId('share-row')).toHaveCount(1);
        expect(mockBackend.shares[0].history).toBe('PURGE');
    });

    test('omits the bucket for a whole-connection share', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
        await page.goto('/s3-connections');

        await page.getByTestId('connection-row-share').click();
        await page.getByTestId('share-email').fill('bob@acme.io');
        await page.getByTestId('share-submit').click();

        await expect(page.getByTestId('share-row')).toHaveCount(1);
        // Absent, not blank: the backend reads an empty-but-present bucket as a 400,
        // because treating it as "share everything" would be a silent over-grant.
        expect(mockBackend.shares[0].bucket).toBeUndefined();
    });

    test('revokes a share', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
        mockBackend.shares.push({
            shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io',
            bucket: 'media', keyPrefix: '', permission: 'READ',
            createdAt: '2026-08-26T10:00:00',
            notifiedAt: null, notifyStatus: 'PENDING',
            acceptedAt: null,
        });
        await page.goto('/s3-connections');

        await page.getByTestId('connection-row-share').click();
        await expect(page.getByTestId('share-row')).toHaveCount(1);
        await page.getByTestId('share-row-revoke').click();
        await page.getByRole('button', { name: 'Yes' }).click();

        await expect(page.getByTestId('share-empty')).toBeVisible();
        expect(mockBackend.shares).toHaveLength(0);
    });
});

test.describe('connection sharing — scope row layout', () => {

    // Long enough that the dropdown once showed only "ac" of it beside the prefix field.
    const BUCKET = 'acme-prod-assets';

    test('shows the whole bucket name next to the prefix field', async ({ page, mockBackend }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await openFolderScope(page, mockBackend, BUCKET);

        // An ellipsis keeps the full name in the DOM, so toHaveText would pass on a clipped
        // label; only the rendered widths tell.
        const label = page.getByTestId('share-bucket').locator('.p-select-label');
        await expect(label).toHaveText(BUCKET);
        const { scrollWidth, clientWidth } = await label.evaluate(el => ({
            scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        }));
        expect(scrollWidth, 'bucket label is clipped').toBeLessThanOrEqual(clientWidth);
        await expect(page.getByTestId('share-prefix')).toBeVisible();
    });

    test.describe('on a phone', () => {
        test.use({ viewport: PHONE_VIEWPORT, hasTouch: true, isMobile: true });

        // The bases above add up to more than a phone's dialog: both fields must shrink rather
        // than widen the row past the dialog's content, which would scroll sideways.
        test('keeps the scope row inside the dialog', async ({ page, mockBackend }) => {
            await openFolderScope(page, mockBackend, BUCKET);

            const content = page.getByRole('dialog').locator('.p-dialog-content');
            const { scrollWidth, clientWidth } = await content.evaluate(el => ({
                scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
            }));
            expect(scrollWidth, 'the dialog scrolls sideways').toBeLessThanOrEqual(clientWidth);
            // The inner dropdown is the part that collapsed; its host kept a share of the row.
            const bucket = (await page.getByTestId('share-bucket').boundingBox())!;
            expect(bucket.width, 'bucket picker squeezed shut').toBeGreaterThan(100);
        });

        test('shows each share as a card, without the header row', async ({ page, mockBackend }) => {
            mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
            mockBackend.shares.push({
                shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: '', keyPrefix: '',
                permission: 'READ', createdAt: '2026-08-26T10:00:00', notifiedAt: null, notifyStatus: 'PENDING', acceptedAt: null,
            });
            await page.goto('/s3-connections');
            await page.getByTestId('connection-row').first().getByTestId('connection-row-share').click();

            const dialog = page.getByRole('dialog');
            await expect(dialog.getByTestId('share-row')).toHaveCount(1);
            await expect(dialog.locator('.p-datatable-thead')).toBeHidden();
            const { scrollWidth, clientWidth } = await dialog.locator('.p-dialog-content').evaluate(el => ({
                scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
            }));
            expect(scrollWidth, 'the share list scrolls sideways').toBeLessThanOrEqual(clientWidth);
        });
    });
});

test.describe('connection sharing — list visibility', () => {

    test('shows how many people a connection is shared with, and who', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
        mockBackend.seedConnection({ connectionId: 'c2', connectionName: 'Nightly backups' });
        mockBackend.shares.push({
            shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io',
            bucket: '', keyPrefix: '', permission: 'READ',
            createdAt: '2026-08-26T10:00:00', notifiedAt: null, notifyStatus: 'PENDING',
            acceptedAt: null,
        });
        await page.goto('/s3-connections');

        // Only the shared connection says so; c2 renders no badge at all.
        const shared = page.getByTestId('connection-row-shared');
        await expect(shared).toHaveCount(1);
        await expect(shared).toHaveText(/1 person/);

        // Sharing from the dialog updates the row behind it, without a reload.
        await page.getByTestId('connection-row').first().getByTestId('connection-row-share').click();
        await page.getByTestId('share-email').fill('carol@acme.io');
        await page.getByTestId('share-submit').click();
        await expect(page.getByTestId('share-row').filter({ hasText: 'carol@acme.io' })).toHaveCount(1);
        await page.keyboard.press('Escape');

        await expect(shared).toHaveText(/2 people/);
        await expect(shared).toHaveAttribute('aria-label', 'Shared with bob@acme.io, carol@acme.io');
        // The addresses live only in the tooltip, so it has to open without a pointer too.
        await shared.focus();
        await expect(page.locator('.p-tooltip-text')).toHaveText('bob@acme.io, carol@acme.io');
    });
});

test.describe('connection sharing — recipient', () => {

    test('shows a shared connection on its own tab with owner and scope', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Mine' });
        mockBackend.seedSharedConnection({
            connectionId: 'c2', connectionName: 'Marketing assets',
            owned: false, ownerEmail: 'anna@acme.io', permission: 'READ', bucketPath: 'media/marketing/',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');

        await page.getByRole('tab', { name: /Shared with me/ }).click();
        const row = page.getByTestId('shared-connection-row');
        await expect(row).toHaveCount(1);
        await expect.soft(page.getByTestId('shared-connection-owner')).toHaveText('anna@acme.io');
        await expect.soft(page.getByTestId('shared-connection-scope')).toHaveText('s3://media/marketing/');
        // The owner-only controls: a recipient cannot edit, delete or re-share.
        await expect.soft(row.getByTestId('connection-row-edit')).toHaveCount(0);
        await expect.soft(row.getByTestId('connection-row-delete')).toHaveCount(0);
        await expect.soft(row.getByTestId('connection-row-share')).toHaveCount(0);
    });

    test('shows no tab bar when nothing was shared', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Mine' });
        await page.goto('/s3-connections');

        await expect(page.getByTestId('connection-row')).toHaveCount(1);
        await expect(page.getByRole('tab')).toHaveCount(0);
    });
});
