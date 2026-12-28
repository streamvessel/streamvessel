import type { FullConfig } from '@playwright/test';

/**
 * Guards `workers: 1` for the two configs that cannot survive without it.
 *
 * The extension suite shares one worker-scoped persistent context, one MiniStack bucket
 * and one chrome.storage; the WebDAV suite shares a persistent context and one server
 * share that every spec file writes to. In both, `workers: 1` is a correctness
 * requirement rather than a tuning choice. It is only a config default, though, and
 * `--workers=N` on the command line silently wins — the failure mode being two contexts
 * racing one bucket or one share, which surfaces as unrelated specs failing rather than
 * as anything pointing here.
 *
 * Also wired into the electron config, whose specs write to the same one share and the same
 * one MiniStack bucket. Not into the web config, which overrides workers on purpose.
 */
export default function globalSetup(config: FullConfig): void {
    if (config.workers !== 1) {
        throw new Error(
            `This e2e config requires workers: 1 (got ${config.workers}). `
            + 'Remove --workers from the command line: the suite shares one browser '
            + 'context and one set of server-side state across every spec.',
        );
    }
}
