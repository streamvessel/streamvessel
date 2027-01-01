import { promises as fs } from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { Encryptor } from './encryptor';

export interface StorageChange {
    key: string;
    value: unknown;
}

/** The store a run without encryption wrote, plain JSON, or null: ciphertext is base64, which never parses as an object. */
export function parsePlaintextStore(raw: string): Record<string, unknown> | null {
    try {
        const data: unknown = JSON.parse(raw);
        return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

export class SafeKv extends EventEmitter {
    private writeQueue: Promise<unknown> = Promise.resolve();

    constructor(private filePath: string, private encryptor: Encryptor) {
        super();
    }

    async get<T>(key: string): Promise<T | undefined> {
        return this.serialize(async () => {
            const all = await this.readAll();
            return all[key] as T | undefined;
        });
    }

    async set(key: string, value: unknown): Promise<void> {
        return this.serialize(async () => {
            const all = await this.readAll();
            all[key] = value;
            await this.writeAll(all);
            this.emit('changed', { key, value } as StorageChange);
        });
    }

    async remove(key: string): Promise<void> {
        return this.serialize(async () => {
            const all = await this.readAll();
            if (!(key in all)) return;
            delete all[key];
            await this.writeAll(all);
            this.emit('changed', { key, value: undefined } as StorageChange);
        });
    }

    // Every file operation runs on this one queue, reads included. Writes need
    // it to avoid clobbering each other's snapshots; reads are on it because
    // writeAll renames over the store, and on Windows a rename onto a path
    // another handle has open is the classic EPERM/EACCES source (a concurrent
    // reader, the indexer, AV). One queue removes that contention instead of
    // retrying around it, and gives the store a single obvious ordering.
    //
    // writeQueue is only ever assigned an already-caught promise, so it cannot
    // reject — a single onFulfilled is enough to chain the next operation.
    private serialize<T>(op: () => Promise<T>): Promise<T> {
        const next = this.writeQueue.then(op);
        this.writeQueue = next.catch((): undefined => undefined);
        return next;
    }

    async getAllWithPrefix(prefix: string): Promise<Record<string, unknown>> {
        return this.serialize(async () => {
            const all = await this.readAll();
            const filtered: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(all)) {
                if (k.startsWith(prefix)) filtered[k] = v;
            }
            return filtered;
        });
    }

    private async readAll(): Promise<Record<string, unknown>> {
        let raw: string;
        try {
            raw = await fs.readFile(this.filePath, 'utf-8');
        } catch (e: any) {
            if (e.code === 'ENOENT') return {};
            // A genuine I/O failure (permissions, locked file) is not the
            // store's fault to repair — surface it.
            throw e;
        }
        // A legitimate store is never empty — even {} encrypts to something. So
        // 0 bytes means a truncated write, and returning {} here would report a
        // healthy-but-empty store that the next set() would happily overwrite,
        // destroying the evidence. Quarantine it like any other corruption.
        if (!raw) {
            await this.quarantine(new Error('store file is empty'));
            return {};
        }

        try {
            return JSON.parse(this.encryptor.decrypt(raw));
        } catch (e) {
            const migrated = await this.encryptPlaintextStore(raw);
            if (migrated) return migrated;
            // Undecryptable or unparseable: a half-written file from a crash,
            // or a plaintext store now being read through safeStorage (or vice
            // versa) after DPAPI availability changed. Rethrowing here would
            // take get, getAllWithPrefix AND set down permanently — set reads
            // before it writes, so the app could not even repair itself.
            await this.quarantine(e);
            return {};
        }
    }

    /**
     * A store written by an earlier run without safeStorage is plain JSON. Once encryption is available again, encrypt it in place
     * rather than quarantining it: a quarantined copy would keep every secret key in the clear
     * beside a store that reports itself encrypted, and the user would lose their connections.
     */
    private async encryptPlaintextStore(raw: string): Promise<Record<string, unknown> | null> {
        if (!this.encryptor.isAvailable()) return null;
        const data = parsePlaintextStore(raw);
        if (data) await this.writeAll(data);
        return data;
    }

    private async quarantine(cause: unknown): Promise<void> {
        const target = await this.freeQuarantinePath();
        console.error('[SafeKv] unreadable store, moving it aside and starting empty:', this.filePath, target, cause);
        // Deliberately NOT swallowed. The likeliest reason a rename fails —
        // the file is locked by AV, the indexer, or a backup agent — is also a
        // likely reason the read failed, i.e. the store is intact and this is
        // transient. Returning {} here would let the next set() rename over a
        // recoverable store with no backup anywhere. Fail closed instead: the
        // caller sees an error, the bytes survive, and a retry succeeds once
        // the lock clears.
        await fs.rename(this.filePath, target);
    }

    // Never clobber an earlier quarantine: a DPAPI identity change (restored
    // backup, roaming profile, copied %APPDATA%) leaves the ciphertext intact
    // but undecryptable, and a second failure weeks later would otherwise
    // overwrite the only copy of the original credentials.
    private async freeQuarantinePath(): Promise<string> {
        const base = `${this.filePath}.corrupt`;
        try {
            await fs.access(base);
        } catch {
            return base;
        }
        return `${base}-${Date.now()}`;
    }

    private async writeAll(data: Record<string, unknown>): Promise<void> {
        const json = JSON.stringify(data);
        const encrypted = this.encryptor.encrypt(json);
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        // Write-then-fsync-then-rename. rename is atomic within a volume, but
        // only for the DIRECTORY ENTRY — the bytes may still be sitting in the
        // page cache. Without the fsync, a power loss just after the rename can
        // commit a 0-byte or partial file while the previous good store is
        // already gone, which is the exact crash this is meant to survive. This
        // is a credential store; the extra flush is worth it.
        const tmpPath = `${this.filePath}.tmp`;
        const handle = await fs.open(tmpPath, 'w');
        try {
            // Security: the store's own file; no part of its path comes from input.
            await handle.writeFile(encrypted, 'utf-8'); // nosec
            await handle.sync();
        } finally {
            await handle.close();
        }
        await fs.rename(tmpPath, this.filePath);
    }
}
