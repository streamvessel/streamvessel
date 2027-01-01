import fs from 'fs';
import { parsePlaintextStore } from './safe-kv';

/**
 * Whether a Mac's user refused the app its Keychain item while the store is encrypted under it.
 *
 * macOS asks again after every update of an ad-hoc signed build, whose signature is new each time.
 * Going on without the key would move the store aside as unreadable and start an empty one in plain
 * text (safe-kv.ts), so main.ts says what happened and quits instead. With no store yet, or one an
 * earlier run wrote in plain text, nothing is lost by going on.
 */
export function keychainRefused(platform: NodeJS.Platform, encryptionAvailable: boolean, storeFile: string): boolean {
    if (platform !== 'darwin' || encryptionAvailable) return false;
    try {
        const raw = fs.readFileSync(storeFile, 'utf-8');
        return raw !== '' && !parsePlaintextStore(raw);
    } catch {
        return false;
    }
}
