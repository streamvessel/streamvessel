// Shared e2e constants. Single source of truth for values that were previously
// inlined across multiple specs.

// The baseline chrome.storage.local state most specs want: past the welcome
// page and with both engagement prompts suppressed. The account prompt has to be
// suppressed for the same reason the rate prompt does: its activation gate is
// `first_bucket_listed_at`, which this seeds, so every spec would otherwise load
// with a 3rem banner on top and the layout shifted under it. Returns a FRESH object each call so
// `first_bucket_listed_at` is current.
//
// The view is pinned because these specs were written against the tree-table and
// address its DOM. A spec that wants the real first-time default has to clear it —
// explorer-view-toggle.spec.ts is the one that does.
export function makeBaselineStorage(): Record<string, unknown> {
    return {
        onboarding_welcome_shown: true,
        first_bucket_listed_at: Date.now(),
        rate_prompt_state: 'dismissed_forever',
        account_cta_state: 'dismissed_forever',
        explorer_view: 'tree-table',
    };
}

// The inverse of the baseline's prompt suppression: what a prompt spec seeds to
// arm its own banner. Kept beside the suppression so the two cannot drift. Only the
// specs in e2e/cloud/ call it, and the hosted build's copy of that folder relies on it,
// so it is not dead code here.
export function armEngagementPrompt(id: 'rate_prompt' | 'account_cta', ageDays = 5): Record<string, unknown> {
    const since = Date.now() - ageDays * 24 * 60 * 60 * 1000;
    return {
        first_bucket_listed_at: since,
        extension_install_at: since,
        // Every gate, not only the state: a profile carrying a prior impression would
        // fail the cooldown and read as a broken prompt rather than a stale seed.
        [`${id}_state`]: 'idle',
        [`${id}_next_check_at`]: null,
        [`${id}_last_shown_at`]: null,
        [`${id}_shown_count`]: 0,
        [`${id}_backoff_step`]: 0,
    };
}

// Viewport sizes shared across the layout specs. 991px is the layout
// breakpoint (assets/layout/styles/layout/_responsive.scss): below it the
// sidebar is hidden and `.layout-main-container` loses its margin-left and
// changes padding. 768px is where a fresh explorer open starts on the
// tree-table (a mounted two-pane view survives below it).
export const DESKTOP_VIEWPORT = { width: 1280, height: 720 };
export const TABLET_VIEWPORT = { width: 768, height: 1024 };
export const PHONE_VIEWPORT = { width: 390, height: 844 };
