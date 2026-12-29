import path from 'path';
import type { RunProgram } from './disk-ops';

/**
 * The Recycle Bin's size check (spec § 6, spike 2). `shell.trashItem` deletes a single file
 * over the bin's maximum **permanently** and still resolves, so before a file is trashed its size
 * is held against the bin's maximum on its volume, read from
 * `HKCU\…\Explorer\BitBucket\Volume\{GUID}` (`MaxCapacity` in MB, `NukeOnDelete`). Without a native
 * module: the GUID from `mountvol <drive>\ /L`, the values from `reg query`, once per volume per
 * batch. Where the limit cannot be known, only files under `UNKNOWN_LIMIT_BYTES` are trashed.
 *
 * A folder is not held to it: trashItem refuses a folder holding a file over the maximum, and
 * deletes nothing (spike 2), so a folder is always tried, and a refusal is one like any other.
 * Where the bin itself cannot be known (no volume GUID, a value that could not be read, a path
 * through a link or another volume), nothing is trashed, a folder neither: all of it is asked about.
 *
 * On macOS and Linux, trashItem moves to the Trash or fails, and never deletes: nothing is held back.
 */

/** What is trashed where the bin's maximum is unknown: a bound below any default Windows sets. */
export const UNKNOWN_LIMIT_BYTES = 16 * 1024 * 1024;

const BITBUCKET = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume';
/** Group Policy's bin settings, which override the per-volume ones and are not read here. */
const POLICIES = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer',
];
const POLICY_VALUES = /^\s*(RecycleBinSize|NoRecycleFiles)\s+REG_/im;

/**
 * A volume's bin: its maximum in bytes, or unknown; and whether it deletes rather than keeps,
 * which is also what a bin that could not be read is taken to do.
 */
export interface BinLimit {
    maxBytes?: number;
    nuke?: boolean;
}

/** One item to trash, as the disk process found it. */
export interface TrashCandidate {
    path: string;
    kind: 'file' | 'folder';
    size?: number;
    /** The path passes through a link, junction or mount point below its drive: its volume is not the drive's. */
    throughLink?: boolean;
}

/** Why a delete kept nothing for an item: it was gone before the check. */
export const GONE = 'This is no longer on this computer.';

export type TrashVerdict = { trash: true } | { trash: false; reason: string };

/** The bin's name where it is the subject of a sentence: Windows' word, or macOS' and Linux's. */
export function binOf(platform: string): string {
    return platform === 'win32' ? 'the Recycle Bin' : 'the Trash';
}

/** Why the bin will not keep an item, as the check found before trying. */
export function tooBig(platform: string): string {
    return platform === 'win32'
        ? 'Too big for the Recycle Bin, or this drive has none.'
        : 'The Trash cannot take this.';
}

/** Why the bin did not keep an item it was given. */
export function notTaken(platform: string): string {
    const bin = binOf(platform);
    return `${bin[0].toUpperCase()}${bin.slice(1)} did not take it.`;
}

/** Whether `candidate` may be trashed under `limit`: fails closed where the limit is unknown. */
export function verdictOf(candidate: TrashCandidate, limit: BinLimit, platform = 'win32'): TrashVerdict {
    const refused: TrashVerdict = { trash: false, reason: tooBig(platform) };
    // Through a link, the bin read is the drive's, not the one the item is on.
    if (limit.nuke || candidate.throughLink) return refused;
    if (candidate.kind === 'folder') return { trash: true };
    const size = candidate.size;
    if (size === undefined) return refused;
    return size < (limit.maxBytes ?? UNKNOWN_LIMIT_BYTES) ? { trash: true } : refused;
}

/** `reg query` answered that the key is not there: exit code 1, as against a timeout or no `reg`. */
function absent(error: unknown): boolean {
    const failed = error as { code?: unknown; killed?: boolean; signal?: unknown };
    return failed?.code === 1 && !failed.killed && !failed.signal;
}

/** `C:\` for a path on drive C; undefined for anything else (a UNC path, a relative one). */
export function driveOf(file: string): string | undefined {
    const root = path.win32.parse(file).root;
    return /^[A-Za-z]:\\$/.test(root) ? root.toUpperCase() : undefined;
}

/** The volume GUID `mountvol C:\ /L` prints, braces included. */
export function guidOf(mountvol: string): string | undefined {
    return /\\\\\?\\Volume(\{[0-9A-Fa-f-]{36}\})\\/.exec(mountvol)?.[1];
}

/** One REG_DWORD value from `reg query` output, or undefined. */
export function dwordOf(regQuery: string, name: string): number | undefined {
    for (const line of regQuery.split(/\r?\n/)) {
        const match = /^\s*(\S+)\s+REG_DWORD\s+0x([0-9a-fA-F]+)/.exec(line);
        if (match && match[1].toLowerCase() === name.toLowerCase()) {
            return parseInt(match[2], 16);
        }
    }
    return undefined;
}

/**
 * The bin limits of the volumes one batch touches, each read once. Every reading that fails
 * leaves the limit unknown, which `verdictOf` treats as small.
 */
export class BinLimits {

    private readonly byDrive = new Map<string, Promise<BinLimit>>();
    private policy: Promise<'off' | 'sized' | undefined> | undefined;

    constructor(private readonly run: RunProgram, private readonly platform: string) {
    }

    limitFor(file: string): Promise<BinLimit> {
        if (this.platform !== 'win32') return Promise.resolve({ maxBytes: Infinity });
        const drive = driveOf(file);
        // A network share or a device path: no bin this reads.
        if (!drive) return Promise.resolve({ nuke: true });
        if (!this.byDrive.has(drive)) this.byDrive.set(drive, this.read(drive));
        return this.byDrive.get(drive);
    }

    private async read(drive: string): Promise<BinLimit> {
        // Neither waits on the other.
        const [policy, mounted] = await Promise.all([this.governed(), this.run('mountvol', [drive, '/L']).catch(() => '')]);
        // Turned off by policy: nothing goes to the bin. Sized by policy: its limit is not the
        // volume's, but the volume's own "delete at once" still holds.
        if (policy === 'off') return { nuke: true };
        // No GUID (a mapped or substituted drive among them): no bin this can read.
        const guid = guidOf(mounted);
        if (!guid) return { nuke: true };
        let values: string;
        try {
            values = await this.run('reg', ['query', `${BITBUCKET}\\${guid}`]);
        } catch (error) {
            // A volume Windows never wrote bin settings for keeps its defaults: kept, size unknown.
            if (absent(error)) return {};
            return { nuke: true };
        }
        const nuke = dwordOf(values, 'NukeOnDelete');
        const max = policy === 'sized' ? undefined : dwordOf(values, 'MaxCapacity');
        return {
            ...(nuke ? { nuke: true } : {}),
            ...(max !== undefined ? { maxBytes: max * 1024 * 1024 } : {}),
        };
    }

    /**
     * What Group Policy sets for the bin: `off` (`NoRecycleFiles` on, or a policy key that could
     * not be read, which may turn it off), `sized` (any other bin policy: its limit is then not
     * the volume's), or nothing.
     */
    private governed(): Promise<'off' | 'sized' | undefined> {
        // A key that is not there sets nothing; one that could not be read may turn the bin off,
        // and is taken to: nothing is sent to a bin that may delete without the dialog.
        const UNREAD = '\0unread';
        this.policy ??= Promise.all(POLICIES.map(key => this.run('reg', ['query', key])
            .catch(error => absent(error) ? '' : UNREAD)))
            .then(outputs => {
                if (outputs.some(out => out === UNREAD || (dwordOf(out, 'NoRecycleFiles') ?? 0) !== 0)) return 'off';
                return outputs.some(out => POLICY_VALUES.test(out)) ? 'sized' : undefined;
            });
        return this.policy;
    }
}
