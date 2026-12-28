import type { SafeKv } from './storage/safe-kv';

const UPDATE_STORAGE_KEY = 'extensionUpdate';
const REOPEN_STORAGE_KEY = 'reopenAfterUpdate';
const TOAST_STORAGE_KEY = 'updateAppliedToast';

// Mirrors src/extension/background.js; the renderer consumes the toast with the
// same window (extension-update.service.ts passes 60_000).
export const REOPEN_TTL_MS = 60_000;

interface StoredUpdate { available?: boolean; version?: string }
interface StoredReopen { url?: string; requestedAt?: number }

// Strictly-newer comparison over leading numeric segments ('1.2.10' > '1.2.9').
// Anything unparseable compares as NOT newer, so a malformed entry gets cleared
// rather than pinning the banner forever.
export function isNewerVersion(candidate: string, current: string): boolean {
    const parse = (v: string) => String(v).split('.').map((s) => Number.parseInt(s, 10));
    const a = parse(candidate);
    const b = parse(current);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i];
        const y = b[i];
        if (!Number.isFinite(x)) return false;
        if (!Number.isFinite(y)) return true;
        if (x !== y) return x > y;
    }
    return false;
}

/**
 * The desktop counterpart of background.js's `reopenAfterUpdateIfPending` +
 * the onInstalled "clear the stale update flag" step. SafeKv lives in userData
 * and therefore survives quitAndInstall(), so without this the freshly-updated
 * app boots holding the PREVIOUS version's state: `extensionUpdate` still says
 * an update is available (banner reappears, for the version already running)
 * and the "updated to vX" toast — which nothing else ever writes on desktop —
 * never appears.
 *
 * Unlike the extension there is no tab to reopen: the app opens its window on
 * launch regardless, so the reopen entry's only remaining job is to signal that
 * this boot is the one right after an applied update.
 */
export async function reconcilePostUpdate(
    kv: SafeKv,
    currentVersion: string,
    now: () => number = Date.now,
): Promise<void> {
    try {
        const stored = await kv.get<StoredUpdate>(UPDATE_STORAGE_KEY);
        // Only drop it once we are actually running that version or newer —
        // clearing unconditionally would hide a real pending update from a user
        // who quit without restarting.
        if (stored && !isNewerVersion(stored.version ?? '', currentVersion)) {
            await kv.remove(UPDATE_STORAGE_KEY);
        }

        const reopen = await kv.get<StoredReopen>(REOPEN_STORAGE_KEY);
        if (reopen === undefined) return;
        // Always clear, stale or fresh (same as the extension).
        await kv.remove(REOPEN_STORAGE_KEY);
        if (typeof reopen.requestedAt !== 'number') return;
        if (now() - reopen.requestedAt > REOPEN_TTL_MS) return;

        await kv.set(TOAST_STORAGE_KEY, { version: currentVersion, writtenAt: now() });
    } catch (e) {
        // Best-effort: a failure here costs a toast or leaves a stale banner,
        // neither of which is worth blocking startup over.
        console.warn('[post-update] reconciliation failed:', e);
    }
}
