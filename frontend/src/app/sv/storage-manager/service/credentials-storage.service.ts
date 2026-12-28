import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { Connection, isS3Connection } from './dto/connection';
import { S3Connection } from './dto/S3Connection';
import { ConnectorId, DEFAULT_CONNECTOR } from '../connectors/connector-id';

/** Where a connector keeps a sign-in that must not live on the record itself. */
export const TOKEN_PREFIX = 'GHT_';

@Injectable({
  providedIn: 'root'
})
export class CredentialsStorageService {
    // Historical name: this held only S3 connections when it was written. Changing it
    // would orphan every connection already in a user's store.
    private keyPrefix = 'S3C_';

    /**
     * Records read so far, by storage key; null is a known miss. A folder copy asks for the
     * same two records once per object, and every read is a round trip to the store made
     * inside the Angular zone — a change detection pass each. A write from this service, or
     * a change the store reports from anywhere, drops the entry.
     */
    private readonly read = new Map<string, Connection | null>();

    constructor(private storage: KeyValueStorage) {
        this.storage.onChangedWithPrefix(this.keyPrefix)
            .subscribe(change => this.read.delete(change.key));
    }

    async put(key: string, value: Connection): Promise<void> {
        // Dropped on both sides of the write: a read in flight during it re-fills the entry
        // with the record the store still held.
        this.read.delete(this.createKey(key));
        await this.storage.set(this.createKey(key), value);
        this.read.delete(this.createKey(key));
    }

    /** Null when the stored record belongs to another connector. Whichever connector
     *  owns it when none is named. */
    async get(key: string, connector?: ConnectorId): Promise<Connection | null> {
        const v = await this.stored(this.createKey(key));
        return v && (connector === undefined || connectorOf(v) === connector) ? v : null;
    }

    /** A copy of the record, so a caller's edit is not the next caller's read. Shallow: the
     *  one nested field, a Drive record's granted roots, is never edited in place today. */
    private async stored(storageKey: string): Promise<Connection | null> {
        if (!this.read.has(storageKey)) {
            this.read.set(storageKey, (await this.storage.get<Connection>(storageKey)) ?? null);
        }
        const v = this.read.get(storageKey);
        return v ? { ...v } : null;
    }

    /** The narrow read for S3 request signing, so no caller has to cast. */
    async getS3(key: string): Promise<S3Connection | null> {
        const v = await this.get(key, 's3');
        return v && isS3Connection(v) ? v : null;
    }

    /** Every connector when none is named. */
    async getAll(connector?: ConnectorId): Promise<Connection[]> {
        const allItems = await this.storage.getAllWithPrefix(this.keyPrefix);
        return Object.values(allItems)
            .map(v => v as Connection)
            .filter(v => connector === undefined || connectorOf(v) === connector);
    }

    // Connector-blind on purpose: filtering here would later break deleting a record
    // whose connector the caller does not know. The sign-in a connector keeps beside the
    // record goes with it, or it would outlive the only thing pointing at it.
    async remove(key: string): Promise<void> {
        this.read.delete(this.createKey(key));
        await this.storage.remove(this.createKey(key));
        this.read.delete(this.createKey(key));
        await this.storage.remove(TOKEN_PREFIX + key);
    }

    private createKey(key: string): string {
        return this.keyPrefix + key;
    }
}

function connectorOf(c: Connection): ConnectorId {
    return c.connector ?? DEFAULT_CONNECTOR;
}
