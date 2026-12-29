import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import type { DiskPin } from '../../shared/disk';
import type { Place } from './disk-paths';

/** A pinned folder: the root id the page names, and where it is, which only main ever reads. */
export interface Pin {
    id: string;
    path: string;
}

/** Most folders one person pins; past it, Add a folder… refuses. */
export const MAX_PINS = 50;

/** `pin-` and ten letters or digits: lowercase and never a path, as a drive's root id is. */
const PIN_ID = /^pin-[a-z0-9]{10}$/;

export function isPinId(id: unknown): id is string {
    return typeof id === 'string' && PIN_ID.test(id);
}

/**
 * Whether `folder` is a path a pin may hold: absolute and climbing nowhere. On Windows a drive's
 * path, or a share (`\\host\share\…`), which is why pins exist: a share reaches This PC no other way.
 * A device path (`\\?\`, `\\.\`) is refused. Only a folder the person picked in main's own dialog
 * is ever added, so a share is one they chose; the check holds for the pins file read back too.
 */
export function isPinnablePath(folder: unknown, platform: string): folder is string {
    if (typeof folder !== 'string' || folder.length === 0 || folder.length > 32_000 || folder.includes('\0')) return false;
    if (platform === 'win32') {
        const drive = /^[A-Za-z]:[\\/]/.test(folder);
        const share = /^\\\\[^\\/?.][^\\/]*\\[^\\/]+/.test(folder);
        if (!drive && !share) return false;
        return !folder.split(/[\\/]/).includes('..');
    }
    return path.posix.isAbsolute(folder) && !folder.split('/').includes('..');
}

/** What a pin is called on screen: its folder's name, or for a drive or share root, the root itself. */
export function pinName(folder: string, platform: string): string {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const trimmed = folder.length > p.parse(folder).root.length ? folder.replace(/[\\/]+$/, '') : folder;
    return p.basename(trimmed) || trimmed;
}

function sameFolder(a: string, b: string, platform: string): boolean {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const fold = (value: string) => {
        const plain = p.normalize(value).replace(/[\\/]+$/, '');
        return platform === 'win32' || platform === 'darwin' ? plain.toLowerCase() : plain;
    };
    return fold(a) === fold(b);
}

/** The file system calls the pins need, so a test can hold them in memory. */
export interface PinsFiles {
    read(file: string): string | undefined;
    write(file: string, text: string): void;
}

export const realPinsFiles: PinsFiles = {
    read: file => {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch {
            return undefined;
        }
    },
    // Whole or not at all: written beside the file, then renamed over it.
    write: (file, text) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temp, text, 'utf8');
        fs.renameSync(temp, file);
    },
};

/**
 * The folders pinned to This PC, kept by main in a file of its own under `userData`. The page
 * names a pin by its id alone and never sees or sends its path: the page's own store
 * (`storage.json`, which the page writes) would let a page plant a path, so pins are not kept there.
 */
export class DiskPins {
    private pins: Pin[];

    constructor(private readonly file: string, private readonly platform: string,
                private readonly files: PinsFiles = realPinsFiles) {
        this.pins = this.load();
    }

    /** The pins as roots `where` resolves, after Home, the known folders and the drives. */
    places(): Place[] {
        return this.pins.map(pin => ({ id: pin.id, path: pin.path }));
    }

    /** What the page is told of each pin: its id and its folder's name, never its path. */
    list(): DiskPin[] {
        return this.pins.map(pin => ({ id: pin.id, name: pinName(pin.path, this.platform) }));
    }

    /** Pins a folder the person picked; one already pinned answers its own pin. */
    add(folder: string): DiskPin {
        if (!isPinnablePath(folder, this.platform)) throw new Error('That folder cannot be pinned.');
        const known = this.pins.find(pin => sameFolder(pin.path, folder, this.platform));
        if (known) return { id: known.id, name: pinName(known.path, this.platform) };
        if (this.pins.length >= MAX_PINS) throw new Error(`At most ${MAX_PINS} folders can be pinned.`);
        let id: string;
        do {
            id = `pin-${[...randomBytes(10)].map(byte => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('')}`;
        } while (this.pins.some(pin => pin.id === id));
        this.pins = [...this.pins, { id, path: folder }];
        this.save();
        return { id, name: pinName(folder, this.platform) };
    }

    /** Whether there was such a pin. The folder itself is left as it is. */
    remove(id: string): boolean {
        const kept = this.pins.filter(pin => pin.id !== id);
        if (kept.length === this.pins.length) return false;
        this.pins = kept;
        this.save();
        return true;
    }

    /** A pin the file holds that is not one this would add is dropped, as is a file that is no list. */
    private load(): Pin[] {
        const text = this.files.read(this.file);
        if (!text) return [];
        try {
            const read: unknown = JSON.parse(text);
            const listed = Array.isArray(read) ? read : [];
            return listed.filter((pin): pin is Pin => !!pin && isPinId((pin as Pin).id)
                && isPinnablePath((pin as Pin).path, this.platform)).slice(0, MAX_PINS);
        } catch {
            return [];
        }
    }

    private save(): void {
        this.files.write(this.file, JSON.stringify(this.pins, null, 2));
    }
}
