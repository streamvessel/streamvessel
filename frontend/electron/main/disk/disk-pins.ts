import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import type { DiskPin } from '../../shared/disk';
import { pathHolds, Place } from './disk-paths';

/** A pinned folder: the page knows its id; only main reads its path. */
export type Pin = Place;

/** Most folders one person pins; past it, Add a folder… refuses. */
export const MAX_PINS = 50;

/** `pin-` and ten letters or digits: lowercase and never a path, as a drive's root id is. */
const PIN_ID = /^pin-[a-z0-9]{10}$/;

export function isPinId(id: unknown): id is string {
    return typeof id === 'string' && PIN_ID.test(id);
}

/**
 * Absolute, with no `..`. On Windows a drive path or a share (pins are how a share reaches This PC);
 * device paths (`\\?\`, `\\.\`) are refused. Also checks the pins file as it is read back.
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
 * The folders pinned to This PC, in main's own file under `userData`, not in `storage.json`: the
 * page writes that one, and could plant a path in it. The page only ever sees ids and names.
 */
export class DiskPins {
    private pins: Pin[];

    constructor(private readonly file: string, private readonly platform: string,
                private readonly files: PinsFiles = realPinsFiles) {
        this.pins = this.load();
    }

    /** The pins as roots, after Home, the known folders and the drives. */
    places(): readonly Place[] {
        return this.pins;
    }

    list(): DiskPin[] {
        return this.pins.map(pin => this.shown(pin));
    }

    /** Pins a folder the person picked; one already pinned answers its own pin. */
    add(folder: string): DiskPin {
        if (!isPinnablePath(folder, this.platform)) throw new Error('That folder cannot be pinned.');
        const known = this.pins.find(pin => pathHolds(pin.path, folder, this.platform) && pathHolds(folder, pin.path, this.platform));
        if (known) return this.shown(known);
        if (this.pins.length >= MAX_PINS) throw new Error(`At most ${MAX_PINS} folders can be pinned.`);
        let id: string;
        do {
            id = `pin-${[...randomBytes(10)].map(byte => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('')}`;
        } while (this.pins.some(pin => pin.id === id));
        this.pins = [...this.pins, { id, path: folder }];
        this.save();
        return this.shown({ id, path: folder });
    }

    /** Whether there was such a pin. The folder itself is left as it is. */
    remove(id: string): boolean {
        const kept = this.pins.filter(pin => pin.id !== id);
        if (kept.length === this.pins.length) return false;
        this.pins = kept;
        this.save();
        return true;
    }

    /** Drops entries `add` would refuse; a malformed file reads as no pins. */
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

    private shown(pin: Pin): DiskPin {
        return { id: pin.id, name: pinName(pin.path, this.platform) };
    }

    private save(): void {
        this.files.write(this.file, JSON.stringify(this.pins, null, 2));
    }
}
