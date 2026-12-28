import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { sel } from './selectors';

/** The clips under `e2e/fixtures/viewer/`; its README says how each was made. */
export const AVI_FIXTURES = path.join(__dirname, '..', 'fixtures', 'viewer');

const PLAYER = '[data-testid="viewer-content"] avbridge-player';

type Diagnostics = { strategy?: string; videoCodec?: string; runtime?: { framesPainted?: number } };

/** What avbridge reports of the clip it is playing. */
export const diagnostics = (player: Locator) => player.evaluate(el =>
    (el as unknown as { getDiagnostics(): Diagnostics }).getDiagnostics());

/** Waits until the viewer window has started what it shows, with no error. */
export async function settled(page: Page): Promise<void> {
    await expect(page.getByTestId('viewer-loading')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('viewer-state-error')).toHaveCount(0);
}

/** Opens a clip in the viewer window and waits until the player has started. */
export async function openClip(page: Page, key: string): Promise<Locator> {
    await page.locator(sel.feRow(key)).dblclick();
    await settled(page);
    return page.locator(PLAYER);
}

/** Starts playback and waits until it has painted a few frames. */
export async function playUntilPainted(player: Locator): Promise<void> {
    await player.evaluate(el => (el as unknown as HTMLMediaElement).play());
    await expect.poll(async () => (await diagnostics(player)).runtime?.framesPainted ?? 0,
        { timeout: 15_000 }).toBeGreaterThan(5);
}
