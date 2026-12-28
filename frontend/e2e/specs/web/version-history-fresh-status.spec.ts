import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { openExplorerView, openFileRowKebab } from '../../helpers/explorer';

/**
 * Versioning changed in the provider's console while the app was open: the dialog must not go on
 * saying what the session first read. The mock serves no restore, so these stop at the moment the
 * dialog asks again; nothing is written.
 */
test.beforeEach(async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'history' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', [
        { bucket: 'mock-bucket', key: 'notes.txt', size: 5, lastModified: '2026-12-21T10:30:00Z' }]);
    mockBackend.seedObjectContent(connectionId, 'mock-bucket', 'notes.txt', 'three');
    // The current file was written while the bucket was not versioning: a suspended restore destroys it.
    mockBackend.seedVersions(connectionId, 'mock-bucket', 'notes.txt', [
        { versionId: 'null', latest: true, lastModified: '2026-12-21T10:30:00Z', body: 'three' },
        { versionId: 'v2', latest: false, lastModified: '2026-12-21T10:20:00Z', body: 'two' },
        { versionId: 'v1', latest: false, lastModified: '2026-12-20T09:00:00Z', body: 'one' },
    ]);
    mockBackend.assistant.versioning.set(`${connectionId}|mock-bucket`, 'ON');
    test.info().annotations.push({ type: 'connection', description: connectionId });
    await page.goto(`/s3-explorer?open=${connectionId}`);
    await openExplorerView(page);
});

const versioningKey = () => `${test.info().annotations.find(note => note.type === 'connection')!.description}|mock-bucket`;

test('versioning suspended in the console since the session read it: the dialog says so on opening', async ({ page, mockBackend }) => {
    // The menu asks first, as the session's answer.
    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    const dialog = page.getByTestId('version-history');
    await expect(dialog.getByTestId('version-history-status')).toHaveText('VERSIONING ON', { timeout: 15_000 });
    await dialog.getByTestId('version-history-close').click();

    mockBackend.assistant.versioning.set(versioningKey(), 'SUSPENDED');
    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();

    await expect(dialog.getByTestId('version-history-status')).toHaveText('SUSPENDED', { timeout: 15_000 });
    await expect(dialog.getByTestId('version-history-suspended')).toBeVisible();
});

test('versioning suspended while the restore was being confirmed: it asks again, and restores nothing', async ({ page, mockBackend }) => {
    let restores = 0;
    await page.route(/\/object\/versions\/restore/, route => { restores++; return route.abort(); });
    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    const dialog = page.getByTestId('version-history');
    await expect(dialog.getByTestId('version-row')).toHaveCount(3, { timeout: 15_000 });
    await dialog.getByTestId('version-history-restore').click();
    const confirmation = dialog.getByTestId('version-history-confirm');
    await expect(confirmation).toContainText('the current one stays in the history');

    mockBackend.assistant.versioning.set(versioningKey(), 'SUSPENDED');
    await dialog.getByTestId('version-history-confirm-restore').click();

    await expect(confirmation).toContainText("This bucket's versioning has just changed.");
    await expect(confirmation).toContainText('the current file will be replaced and not kept');
    await expect(dialog.getByTestId('version-history-status')).toHaveText('SUSPENDED');
    expect(restores).toBe(0);
});
