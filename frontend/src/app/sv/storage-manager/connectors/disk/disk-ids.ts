import { userFacing } from '../../../../service/user-facing-error';

/** The built-in connection's one fixed id. It is never stored: `listConnections` appends it. */
export const THIS_PC_ID = 'this-pc';

/** What the connection is called on screen. */
export const THIS_PC_NAME = 'This PC';

/** A folder pinned to This PC (`pin-…`, main's `disk-pins.ts`). */
export function isPinRootId(rootId: string): boolean {
    return /^pin-[a-z0-9]{10}$/.test(rootId);
}

/** Each pin's folder name, by root id, as main last listed them. */
const pinNames = new Map<string, string>();

/** The pins' names as main lists them all; one no longer listed is forgotten. */
export function setPinNames(pins: readonly { id: string; name: string }[]): void {
    pinNames.clear();
    addPinNames(pins);
}

export function addPinNames(pins: readonly { id: string; name: string }[]): void {
    pins.forEach(pin => pinNames.set(pin.id, pin.name));
}

export function isPinNameKnown(rootId: string): boolean {
    return pinNames.has(rootId);
}

export function forgetPinName(rootId: string): void {
    pinNames.delete(rootId);
}

const DRIVE_ROOT = /^drive-([a-z])$/;

/** A drive's root (`drive-c`), which only Windows has. */
export function isDriveRootId(rootId: string): boolean {
    return DRIVE_ROOT.test(rootId);
}

/** What a root of This PC is called on screen: `home` is Home, `drive-c` is Drive C:, a pin its folder's name. */
export function diskRootLabel(rootId: string): string {
    if (isPinRootId(rootId)) { return pinNames.get(rootId) ?? 'Pinned folder'; }
    const drive = DRIVE_ROOT.exec(rootId);
    if (drive) { return `Drive ${drive[1].toUpperCase()}:`; }
    return rootId ? rootId[0].toUpperCase() + rootId.slice(1) : rootId;
}

/** `.`, `..`, and either written with `%2e`. */
const DOTS = /^(\.|%2e){1,2}$/i;

/**
 * Whether `id` is a disk id: forward-slash segments under the root, a folder with its trailing
 * slash, `''` the root itself. A leading separator, `\`, `:` (a drive letter, an alternate data
 * stream), NUL, an empty segment and a `.` or `..` are refused, so one file has one id and none
 * climbs out of its root. Main applies the same rule (`electron/main/disk/disk-paths.ts`), and its
 * check is the one that holds; this one fails the call before it crosses.
 */
export function isDiskId(id: unknown): id is string {
    if (typeof id !== 'string') { return false; }
    if (id === '') { return true; }
    if (/[\\:\0]/.test(id) || id.startsWith('/')) { return false; }
    const segments = (id.endsWith('/') ? id.slice(0, -1) : id).split('/');
    return segments.every(segment => segment !== '' && !DOTS.test(segment));
}

export class NotADiskId extends Error {
    constructor() {
        super('That is not a path on this computer.');
        this.name = 'NotADiskId';
        userFacing(this);
    }
}

/** The id, or a refusal. */
export function diskId(id: string): string {
    if (!isDiskId(id)) { throw new NotADiskId(); }
    return id;
}

/**
 * Names Windows writes into folders on its own, hidden in the views as Explorer hides them. Never
 * in a walk: a moved folder that skipped them would be left behind non-empty.
 */
const VIEW_HIDDEN = new Set(['desktop.ini', 'thumbs.db']);

export function hiddenInViews(name: string): boolean {
    return VIEW_HIDDEN.has(name.toLowerCase());
}
