// Prepares the two patched extension copies the e2e suite loads. See
// e2e/README.md § "Which extension build the suite uses".

import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface E2eExtensionDirs {
    built: string;   // The published build — never cleared, never patched.
    granted: string;
    ungranted: string;
    staging: string;
}

function removeDir(dir: string): void {
    // maxRetries: on Windows a Chrome from an aborted run can still hold a handle.
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

// Never fatal: a failed removal must not replace the error that triggered it, nor
// fail a run whose loadable copies are already in place.
function removeQuietly(dir: string): void {
    try {
        removeDir(dir);
    } catch (err) {
        console.warn('[e2e] could not remove', dir, err);
    }
}

// Strict, unlike removeQuietly: a survivor here comes back as stale files inside a
// copy, with nothing at that point naming the cause.
function clearE2eDirs(managed: readonly string[]): void {
    for (const dir of managed) {
        try {
            removeDir(dir);
        } catch (err) {
            throw new Error(
                `[e2e] could not clear ${dir} — something is holding a handle on it: Chrome `
                + 'from an aborted run, or a process indexing the checkout',
                { cause: err },
            );
        }
    }
}

// Playwright can't click the native chrome.permissions prompt, so the headless
// suite needs the optional origins granted at install time instead.
function foldOptionalHostPermissions(dir: string): void {
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const optional: string[] = manifest.optional_host_permissions ?? [];
    if (optional.length === 0) return;
    manifest.host_permissions = Array.from(
        new Set([...(manifest.host_permissions ?? []), ...optional]),
    );
    delete manifest.optional_host_permissions;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 4) + '\n');
}

/**
 * Both loadable copies carry the e2e environment and differ in host permissions alone.
 * Patch the staging copy first, then copy out — and never rename a directory into
 * place: a watcher's handle on a fresh directory fails that with EPERM on Windows.
 */
export function prepareExtensionDirs(dirs: E2eExtensionDirs, patch: (dir: string) => void): void {
    const managed = [dirs.granted, dirs.ungranted, dirs.staging];
    clearE2eDirs(managed);
    try {
        cpSync(dirs.built, dirs.staging, { recursive: true });
        patch(dirs.staging);
        cpSync(dirs.staging, dirs.ungranted, { recursive: true });
        foldOptionalHostPermissions(dirs.staging);
        cpSync(dirs.staging, dirs.granted, { recursive: true });
    } catch (err) {
        for (const dir of managed) {
            removeQuietly(dir);
        }
        throw err;
    }
    removeQuietly(dirs.staging);
}
