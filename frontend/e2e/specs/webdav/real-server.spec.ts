import { test, expect } from '../../fixtures/extension';
import { openExtensionPage, closeExtraPages } from '../../helpers/service-worker';
import { resetExtensionStorage } from '../../helpers/extension-storage';
import { makeBaselineStorage } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { addOnThisDevice } from '../../helpers/connection-dialog';
import { VIEWS } from '../../helpers/explorer-views';
import { makeWebDavServerSeed } from '../../helpers/webdav-seed';
import {
    readWebDavFile, seedWebDavShare, webDavExists,
    WEBDAV_SERVER, WEBDAV_SERVER_PASSWORD, WEBDAV_SERVER_USER,
} from '../../helpers/webdav-server';
import { openFileRowKebab, sendHeldDelete } from '../../helpers/explorer';

/**
 * Against the REAL Apache mod_dav from docker-compose, not the route-interception stub.
 *
 * The stub answers what its author expected; this answers what RFC 4918 requires, which is
 * the only thing that makes a passing write test mean anything. These read cases come
 * first because they are what proves the container, the Basic credential, the loopback
 * exemption in assertSecureUrl and the seeding all work — a write spec failing for one of
 * those reasons would be read as a bug in the write.
 */
/**
 * Waits for Test to finish, and says so when it does not.
 *
 * The button is `busy || !complete()`, and the fields stay filled, so it re-enables exactly
 * when `test()` settles. Asserting that first separates the two failures a missing message
 * could mean — the dialog never answered, or it answered something else — which matters here
 * because a real server can hang the dialog in ways a stubbed one cannot: a 401 challenge
 * the browser decides to answer with its own sign-in box leaves this button disabled
 * forever, and the message assertion alone would only ever say "element not found".
 */
async function settled(page: Awaited<ReturnType<typeof openExtensionPage>>): Promise<void> {
    await expect(page.locator(sel.webdavTest),
                 'Test never finished: the dialog is still busy, so no message was rendered')
        .toBeEnabled();
}

test.describe('a real WebDAV server', () => {
    const seed = makeWebDavServerSeed();

    test.beforeEach(async ({ context }) => {
        await seedWebDavShare([
            { path: 'docs/' },
            { path: 'docs/report.pdf', body: 'a report' },
            { path: 'notes.txt', body: 'hello from mod_dav' },
        ]);
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...seed.storage });
        await closeExtraPages(context);
    });

    const open = (context: Parameters<typeof openExtensionPage>[0], id: string) =>
        openExtensionPage(context, id, `#/s3-explorer?open=${seed.id}`);

    for (const view of VIEWS) {
        test(`lists what the server actually holds, in the ${view.name} view`,
             async ({ context, extensionId }) => {
            const page = await open(context, extensionId);
            await view.activate(page);

            await expect(page.locator(view.nameCell('docs'))).toBeVisible({ timeout: 20_000 });
            await expect(page.locator(view.nameCell('notes.txt'))).toBeVisible();
        });
    }

    test('opens a folder the server nested, naming its contents in full', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('docs'))).toBeVisible({ timeout: 20_000 });

        await VIEWS[1].openFolder(page, 'docs');

        await expect(page.locator(VIEWS[1].childCell('docs', 'report.pdf'))).toBeVisible();
    });

    /**
     * The writes, against Apache rather than against a fake that agrees with whoever wrote
     * it. This is what the suite was built for, and the assertion in each case is read back
     * OVER WEBDAV rather than from the screen: a row appearing in the explorer says the app
     * thinks it worked, and the whole class of defect this found — a write swallowed by a
     * sign-in page, a PUT into a collection that does not exist — is the app thinking so
     * while the server holds nothing.
     */
    test('creates a folder the server really has afterwards', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('docs'))).toBeVisible({ timeout: 20_000 });

        await page.locator(`${sel.feActionCreateFolder} button`).click();
        const name = page.locator(sel.createFolderInput);
        await name.pressSequentially('reports');
        await page.locator(sel.createFolderSubmit).click();

        await expect(page.locator(VIEWS[1].nameCell('reports'))).toBeVisible();
        await expect.poll(() => webDavExists('reports/'), { timeout: 10_000 }).toBe(true);
    });

    /**
     * DELETE on a collection is recursive by § 9.6.1, which is why the connector sends one
     * request rather than walking. Asserting the CHILD is gone is what proves that: a
     * delete that removed only the collection entry would leave this behind on a server
     * that did not recurse.
     */
    test('deletes a folder and everything under it', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('docs'))).toBeVisible({ timeout: 20_000 });

        await page.locator(sel.feRowCheckbox('docs')).click();
        await page.locator(`${sel.feActionDelete} button`).click();
        await page.locator(sel.deleteConfirmAccept).click();
        await sendHeldDelete(page);

        await expect.poll(() => webDavExists('docs/report.pdf'), { timeout: 10_000 }).toBe(false);
        await expect.poll(() => webDavExists('docs/')).toBe(false);
    });

    /**
     * The editor's save, read back as bytes. `readWebDavFile` is what makes this more than
     * "the dialog closed without complaining" — it is the round trip the landing-check fix
     * exists to protect, where a write answered by a sign-in page reported success.
     */
    test('saves an edited file, and the server has the new bytes', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });

        await openFileRowKebab(page, 'notes.txt');
        await page.getByText('Edit', { exact: true }).click();
        const editor = page.locator('.monaco-editor').first();
        await expect(editor).toBeVisible({ timeout: 20_000 });
        // Focus can leave the editor while the dialog settles (in CI the Download button took
        // it, before and during the typing), and Save sends only what reached the editor.
        // Type again until the editor holds the whole text.
        await expect(async () => {
            await editor.click();
            await page.keyboard.press('ControlOrMeta+A');
            await page.keyboard.type('rewritten by the editor');
            await expect(editor).toContainText('rewritten by the editor', { timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
        await page.getByRole('button', { name: 'Save' }).click();

        await expect.poll(() => readWebDavFile('notes.txt'), { timeout: 15_000 })
            .toContain('rewritten by the editor');
    });

    /**
     * Plain http reaches this server only because 127.0.0.1 is a loopback LITERAL, which
     * is the one exemption assertSecureUrl makes. Connecting through the dialog rather
     * than a seeded record is what proves that end to end: a check that refused it would
     * fail here rather than in a unit test's idea of the rule.
     */
    test('connects to it over loopback http through the dialog', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, '#/');

        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(WEBDAV_SERVER);
        await page.locator('#webdav-username').fill(WEBDAV_SERVER_USER);
        await page.locator('#webdav-password').fill(WEBDAV_SERVER_PASSWORD);
        await page.locator('#webdav-name').fill('Real server');
        await page.locator(sel.webdavTest).click();

        await settled(page);
        await expect(page.locator(sel.webdavTested)).toBeVisible();
        await expect(page.locator(sel.webdavSave)).toBeEnabled();
    });

    /**
     * Repairing a connection in place.
     *
     * A connection is seeded with a password Apache really rejects — the state a rotated
     * app password leaves behind — and fixed through the Edit button.
     *
     * The proof is a listing from the real server afterwards. That the dialog accepted the
     * password proves only that a PROPFIND answered 2xx; that the SAME connection then
     * browses proves the record was rewritten in place rather than replaced, which is what
     * keeps the saved workspace and the stored secret pointing at something real.
     */
    test('repairs a rejected password through Edit, keeping the same connection',
         async ({ context, extensionId }) => {
        const broken = makeWebDavServerSeed('Rotated server');
        broken.storage[`GHT_${broken.id}`] = { password: 'the-old-rotated-password' };
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...broken.storage });

        const page = await openExtensionPage(context, extensionId, '#/');
        await page.locator(sel.connectionRowEdit).first().click();

        // Prefilled from the record, and the password box deliberately empty.
        await expect(page.locator('#webdav-url')).toHaveValue(WEBDAV_SERVER);
        await expect(page.locator('#webdav-username')).toHaveValue(WEBDAV_SERVER_USER);
        await expect(page.locator('#webdav-password')).toHaveValue('');
        await expect(page.locator(sel.webdavPasswordKept)).toBeVisible();

        await page.locator('#webdav-password').fill(WEBDAV_SERVER_PASSWORD);
        await page.locator(sel.webdavTest).click();
        await settled(page);
        await expect(page.locator(sel.webdavTested)).toBeVisible();
        await page.locator(sel.webdavSave).click();

        const explorer = await openExtensionPage(context, extensionId, `#/s3-explorer?open=${broken.id}`);
        await VIEWS[1].activate(explorer);
        await expect(explorer.locator(VIEWS[1].nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });
    });

    /**
     * Blank means unchanged. The stored secret is never shown back, so an edit that only
     * touches the display name leaves the box empty — and the test has to authenticate
     * with the stored password anyway, or Save never unlocks and the rename is impossible.
     *
     * Against the real server because that is the only place the stored credential is
     * genuinely exercised: a stub would answer 2xx to whatever it was sent, including the
     * empty string this would send if the fallback were dropped.
     */
    test('renames a connection without being asked for the password again',
         async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, '#/');
        await page.locator(sel.connectionRowEdit).first().click();

        await page.locator('#webdav-name').fill('Renamed server');
        // No password typed at all.
        await page.locator(sel.webdavTest).click();
        await settled(page);
        await expect(page.locator(sel.webdavTested)).toBeVisible();
        await page.locator(sel.webdavSave).click();

        const back = await openExtensionPage(context, extensionId, '#/');
        await expect(back.getByText('Renamed server')).toBeVisible({ timeout: 15_000 });
    });

    // A real 401 from Apache, not a stub deciding to send one.
    test('reports a password the server genuinely rejects', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, '#/');

        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(WEBDAV_SERVER);
        await page.locator('#webdav-username').fill(WEBDAV_SERVER_USER);
        await page.locator('#webdav-password').fill('not-the-password');
        await page.locator('#webdav-name').fill('Real server');
        await page.locator(sel.webdavTest).click();

        await settled(page);
        await expect(page.locator(sel.webdavError)).toContainText(/would not accept that sign-in/i);
        await expect(page.locator(sel.webdavSave)).toBeDisabled();
    });

    test('renames a folder, empty subfolder and all', async ({ context, extensionId }) => {
        await seedWebDavShare([
            { path: 'docs/' },
            { path: 'docs/empty/' },
            { path: 'docs/report.pdf', body: 'a report' },
            { path: 'notes.txt', body: 'hello from mod_dav' },
        ]);
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('docs'))).toBeVisible({ timeout: 20_000 });

        await page.locator(sel.feRowCheckbox('docs')).click();
        await page.locator(`${sel.feActionRename} button`).click();
        await page.locator(sel.renameInput).fill('papers');
        await page.locator(sel.renameSubmit).click();

        await expect(page.locator(VIEWS[1].nameCell('papers'))).toBeVisible();
        await expect.poll(() => webDavExists('papers/empty/'), { timeout: 10_000 }).toBe(true);
        expect.soft(await readWebDavFile('papers/report.pdf')).toBe('a report');
        expect.soft(await webDavExists('docs/')).toBe(false);
    });

    test('refuses a name the server already holds', async ({ context, extensionId }) => {
        await seedWebDavShare([
            { path: 'notes.txt', body: 'hello from mod_dav' },
            { path: 'other.txt', body: 'keep me' },
        ]);
        const page = await open(context, extensionId);
        await VIEWS[1].activate(page);
        await expect(page.locator(VIEWS[1].nameCell('notes.txt'))).toBeVisible({ timeout: 20_000 });

        await openFileRowKebab(page, 'notes.txt');
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        await page.locator(sel.renameInput).fill('other.txt');
        await page.locator(sel.renameSubmit).click();

        await expect(page.locator(sel.renameError))
            .toHaveText('A file or folder named other.txt already exists here');
        await expect(page.locator(sel.renameInput)).toBeVisible();
        expect.soft(await readWebDavFile('other.txt')).toBe('keep me');
        expect.soft(await webDavExists('notes.txt')).toBe(true);
    });
});
