import type { Page } from '@playwright/test';
import { test, expect, type MockZoomMeeting } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView, sendHeldDelete } from '../../helpers/explorer';

/**
 * A Webex connection browsed in the Explorer: Recordings → year → month → recording, whose audio
 * and transcript come from the recording's details rather than the month's listing, and a whole
 * recording moved to the Webex recycle bin (one file of it cannot be). The flag is on in the web
 * environments; `?features=WEBEX` keeps the spec independent of that default.
 */

const ID = '4f1c0e8a2b7d4c1e9a3b5d7f9e1c3a5b';
const RECORDING: MockZoomMeeting = {
    uuid: ID, id: 0, topic: 'Design review', startTime: '2026-10-21T09:00:00Z', duration: 45,
    folderName: '2026-10-21 11.00 Design review', totalSize: 200,
    files: [
        { id: 'video', name: 'Recording.mp4', fileType: 'MP4', kind: 'VIDEO', size: 200, status: 'completed' },
        { id: 'audio', name: 'Audio.mp3', fileType: 'MP3', kind: 'AUDIO', size: 0, status: 'completed' },
        { id: 'transcript', name: 'Transcript.vtt', fileType: 'VTT', kind: 'TRANSCRIPT', size: 0, status: 'completed',
            content: 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nBob: hello from the design review\n' },
    ],
};

/** The splitter intercepts pointer events, so the double-click is dispatched in the page. */
const open = (page: Page, name: string) => page.locator(sel.feRow(name)).evaluate((el: HTMLElement) =>
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));

async function enter(page: Page, name: string): Promise<void> {
    await expect(page.locator(sel.feRow(name))).toBeVisible({ timeout: 10_000 });
    await open(page, name);
}

test.describe('a Webex connection in the web app', () => {

    test('browses to a recording, reads its transcript and moves the recording to the recycle bin',
        async ({ page, mockBackend }) => {
            mockBackend.seedWebexRecording(structuredClone(RECORDING));
            const connectionId = mockBackend.seedConnection({
                connectionName: 'My Webex', connector: 'webex', type: 'cloud', owned: true,
                account: 'me@example.com', grantKind: 'personal', grantStatus: 'active',
            }).connectionId!;

            await page.goto(`/s3-explorer?open=${connectionId}&features=WEBEX`);
            await openExplorerView(page);

            await enter(page, 'Recordings');
            await enter(page, '2026');
            await enter(page, '10');
            await expect(page.locator(sel.feRow(RECORDING.folderName))).toBeVisible({ timeout: 10_000 });
            await enter(page, RECORDING.folderName);
            await expect.soft(page.locator(sel.feBreadcrumb)).toContainText(RECORDING.folderName);
            // The month's listing named the video alone; the folder lists every file.
            await expect(page.locator(sel.feRow('Audio.mp3'))).toBeVisible({ timeout: 10_000 });

            await open(page, 'Transcript.vtt');
            await expect(page.locator('.monaco-editor').first())
                .toContainText('hello from the design review', { timeout: 20_000 });
            await page.keyboard.press('Escape');

            // Webex moves whole recordings: a file offers no way to the recycle bin.
            await page.locator(sel.feRow('Recording.mp4')).click({ button: 'right' });
            // Read the menu's own entries: whatever it offers, none moves the file anywhere.
            const entries = page.getByRole('menuitem', { disabled: false });
            await expect(entries.first()).toBeVisible();
            const offered = await entries.allInnerTexts();
            expect.soft(offered.map(t => t.trim()).filter(t => /trash|recycle|delete/i.test(t))).toEqual([]);
            await page.keyboard.press('Escape');

            await page.locator(sel.feBreadcrumb).getByText('10', { exact: true }).click();
            await page.locator(sel.feRow(RECORDING.folderName)).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Move to Webex recycle bin' }).click();
            // A folder asks first, naming where it goes.
            await expect.soft(page.getByRole('dialog')).toContainText('the Webex recycle bin');
            await page.locator(sel.deleteConfirmAccept).click();
            await sendHeldDelete(page);

            await expect.poll(() => mockBackend.webexTrashed, { timeout: 10_000 }).toEqual([`trash:${ID}:*`]);
            await expect(page.locator(sel.feRow(RECORDING.folderName))).toHaveCount(0);
        });
});
