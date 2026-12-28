import { test, expect, type WebMockBackend } from '../../fixtures/web';
import { sel, explorerRowByPath, explorerRowMenuByPath, rowByName } from '../../helpers/selectors';

// A small object copied into an account connection goes up as one presigned PUT, which completes
// at the storage, so the new row's level comes from the link's answer. Without it the row shows the
// connection maximum: Delete on a file in a WRITE folder.
//
// The bucket is faked on the app's own origin, so neither CORS nor a real host is involved.

const BODY = 'a small object\n';

function seed(mock: WebMockBackend): void {
    mock.seedConnection({ connectionId: 'own', connectionName: 'My bucket', type: 'cloud' });
    mock.setBuckets('own', ['mine']);
    mock.seedListing('own', 'mine', '', [
        { bucket: 'mine', key: 'notes.txt', size: BODY.length, lastModified: '2026-11-20T10:00:00Z' },
    ]);
    mock.seedSharedConnection({
        connectionId: 'agency', connectionName: 'Agency drive',
        owned: false, ownerEmail: 'anna@acme.io', permission: 'FULL',
        scopes: [
            { shareId: 's1', bucket: 'media', keyPrefix: 'designs/', permission: 'FULL' },
            { shareId: 's2', bucket: 'media', keyPrefix: 'inbox/', permission: 'WRITE' },
        ],
    });
    mock.setBuckets('agency', ['media']);
    mock.seedListing('agency', 'media', '', [
        { bucket: 'media', key: 'designs/', size: 0, lastModified: '2026-11-20T10:00:00Z', permission: 'FULL' },
        { bucket: 'media', key: 'inbox/', size: 0, lastModified: '2026-11-20T10:00:00Z', permission: 'WRITE' },
    ]);
    const inbox = [{ bucket: 'media', key: 'inbox/report.txt', size: 12, lastModified: '2026-11-20T10:00:00Z', permission: 'WRITE' as const }];
    mock.seedListing('agency', 'media', 'inbox', inbox);
    mock.seedListing('agency', 'media', 'inbox/', inbox);
}

test('a file copied into a WRITE folder is not offered for deletion', async ({ page, mockBackend }) => {
    seed(mockBackend);
    await page.route(/\/fake-s3\/source/, route => route.fulfill({ status: 206, body: BODY }));
    await page.route(/\/fake-s3\/put/, route => route.fulfill({ status: 200, headers: { ETag: '"p1"' }, body: '' }));
    const links = {
        metadata: {
            metadata: [
                { key: 'Content-Type', value: 'text/plain' },
                { key: 'Content-Length', value: BODY.length },
                { key: 'ETag', value: '"e1"' },
            ],
            userMetadata: [],
        },
        sourceUrl: '/fake-s3/source',
        upload: { url: '/fake-s3/put', headers: { 'content-type': 'text/plain' }, permission: 'WRITE' },
    };
    await page.route(/\/be\/api\/s3\/object\/relay-links\/batch/, route => {
        const { objects } = route.request().postDataJSON() as { objects: { sourceKey: string; key: string }[] };
        return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ relays: objects.map(object => ({ ...object, links })), expiresInMinutes: 60 }),
        });
    });
    await page.route(/\/be\/api\/s3\/object\/relay-links(\?|$)/, route => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(links),
    }));

    await page.goto('/');
    await page.locator(`${rowByName('My bucket')} ${sel.connectionRowOpen}`).click();
    await expect(page.locator(explorerRowByPath('notes.txt'))).toBeVisible({ timeout: 30_000 });
    await page.locator(explorerRowMenuByPath('notes.txt')).dispatchEvent('click');
    await page.getByRole('menuitem', { name: 'Copy' }).click();

    // Back is a popstate the router answers, so the in-memory clipboard survives it.
    await page.goBack();
    await page.getByRole('tab', { name: /shared with me/i }).click();
    await page.getByRole('row', { name: /Agency drive/ }).locator('button, a').first().click();
    await expect(page.locator(explorerRowByPath('inbox'))).toBeVisible({ timeout: 30_000 });
    await page.locator(`${explorerRowByPath('inbox')} app-tree-row-toggler`).click();
    await expect(page.locator(explorerRowByPath('inbox/report.txt'))).toBeVisible();
    await page.locator(explorerRowMenuByPath('inbox')).dispatchEvent('click');
    await page.getByRole('menuitem', { name: 'Paste' }).click();
    await expect(page.locator(explorerRowByPath('inbox/notes.txt'))).toBeVisible({ timeout: 30_000 });
    // The Paste menu can still be on screen; a second one open would match Delete twice. A click
    // outside closes it (Escape does not).
    await page.mouse.click(640, 40);
    await expect(page.locator('.p-tieredmenu:visible')).toHaveCount(0);

    await page.locator(explorerRowMenuByPath('inbox/notes.txt')).dispatchEvent('click');
    await expect(page.locator('.p-tieredmenu:visible').getByRole('menuitem', { name: 'Delete' }))
        .toHaveAttribute('aria-disabled', 'true');
});
