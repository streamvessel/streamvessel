import type { Page } from '@playwright/test';
import { test, expect, type MockZoomMeeting } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView, sendHeldDelete } from '../../helpers/explorer';

/**
 * A Zoom connection browsed in the Explorer: Recordings → year → month → meeting, its transcript
 * read through the backend, and a recording moved to the Zoom trash. The flag is on in the web
 * environments; `?features=ZOOM` keeps the spec independent of that default.
 */

const UUID = 'aB/c+dEf==';
const MEETING: MockZoomMeeting = {
    uuid: UUID, id: 81234, topic: 'Weekly sync', startTime: '2026-10-20T12:00:00Z', duration: 30,
    folderName: '2026-10-20 14.00 Weekly sync', totalSize: 300,
    files: [
        { id: 'f-video', name: 'Speaker view.mp4', fileType: 'MP4', kind: 'VIDEO', size: 200, status: 'completed' },
        { id: 'f-vtt', name: 'Transcript.vtt', fileType: 'TRANSCRIPT', kind: 'TRANSCRIPT', size: 60, status: 'completed',
            content: 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nAlice: hello from the weekly sync\n' },
    ],
};

/** The splitter intercepts pointer events, so the double-click is dispatched in the page. */
const open = (page: Page, name: string) => page.locator(sel.feRow(name)).evaluate((el: HTMLElement) =>
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));

async function enter(page: Page, name: string): Promise<void> {
    await expect(page.locator(sel.feRow(name))).toBeVisible({ timeout: 10_000 });
    await open(page, name);
}

test.describe('a Zoom connection in the web app', () => {

    test('browses to a meeting, reads its transcript and moves a recording to the trash', async ({ page, mockBackend }) => {
        mockBackend.seedZoomMeeting(structuredClone(MEETING));
        const connectionId = mockBackend.seedConnection({
            connectionName: 'My Zoom', connector: 'zoom', type: 'cloud', owned: true,
            account: 'me@example.com', grantKind: 'personal', grantStatus: 'active',
        }).connectionId!;

        await page.goto(`/s3-explorer?open=${connectionId}&features=ZOOM`);
        await openExplorerView(page);

        await enter(page, 'Recordings');
        await enter(page, '2026');
        await enter(page, '10');
        await enter(page, MEETING.folderName);
        await expect.soft(page.locator(sel.feBreadcrumb)).toContainText(MEETING.folderName);
        await expect(page.locator(sel.feRow('Speaker view.mp4'))).toBeVisible({ timeout: 10_000 });

        await open(page, 'Transcript.vtt');
        await expect(page.locator('.monaco-editor').first())
            .toContainText('hello from the weekly sync', { timeout: 20_000 });
        await page.keyboard.press('Escape');

        await page.locator(sel.feRow('Speaker view.mp4')).click({ button: 'right' });
        await expect.soft(page.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);
        await page.getByRole('menuitem', { name: 'Move to Zoom trash' }).click();
        await sendHeldDelete(page);

        await expect.poll(() => mockBackend.zoomTrashed, { timeout: 10_000 }).toEqual([`trash:${UUID}:f-video`]);
        await expect(page.locator(sel.feRow('Speaker view.mp4'))).toHaveCount(0);
        await expect(page.locator(sel.feRow('Transcript.vtt'))).toBeVisible();
    });
});
