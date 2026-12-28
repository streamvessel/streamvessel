import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { WebDavSecretStore } from './webdav-secret.store';
import { KeyValueChange, KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { TOKEN_PREFIX } from '../../service/credentials-storage.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebDavSecretStore', () => {
    let storage: MockedObject<KeyValueStorage>;
    let store: WebDavSecretStore;
    let changes: Subject<KeyValueChange>;

    beforeEach(() => {
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'set', 'remove', 'getAllWithPrefix', 'onChangedWithPrefix']);
        storage.set.mockResolvedValue();
        storage.remove.mockResolvedValue();
        changes = new Subject<KeyValueChange>();
        storage.onChangedWithPrefix.mockReturnValue(changes);
        TestBed.configureTestingModule({
            providers: [WebDavSecretStore, { provide: KeyValueStorage, useValue: storage }],
        });
        store = TestBed.inject(WebDavSecretStore);
    });

    // Load-bearing: CredentialsStorageService.remove() clears TOKEN_PREFIX + id
    // connector-blind. Any other prefix orphans the password when the connection goes.
    it('files the password under the prefix the record deletion already clears', async () => {
        await store.put('c1', { password: 'app-password' });

        expect(storage.set).toHaveBeenCalledWith(TOKEN_PREFIX + 'c1', { password: 'app-password' });
    });

    it('reads a stored password back', async () => {
        storage.get.mockResolvedValue({ password: 'app-password' } as any);

        expect(await store.get('c1')).toEqual({ password: 'app-password' });
    });

    it('answers null rather than undefined when nothing is stored', async () => {
        storage.get.mockResolvedValue(undefined as any);

        expect(await store.get('c1')).toBeNull();
    });

    // One keyspace, two shapes: GitHub writes {accessToken}. Trusting it would build an
    // Authorization header reading 'alice:undefined' instead of failing.
    it('answers null for a GitHub token that happens to sit at the same key', async () => {
        storage.get.mockResolvedValue({ accessToken: 'gho_x' } as any);

        expect(await store.get('c1')).toBeNull();
    });

    it('removes under the same prefix', async () => {
        await store.remove('c1');

        expect(storage.remove).toHaveBeenCalledWith(TOKEN_PREFIX + 'c1');
    });
});

/**
 * The client is rebuilt per operation on purpose, so a folder copy of 300 objects asked
 * the store for the same record 300 times — each a round trip through the extension's
 * storage. CredentialsStorageService carries the same cache for the same reason.
 */
describe('WebDavSecretStore caching', () => {
    let storage: MockedObject<KeyValueStorage>;
    let store: WebDavSecretStore;
    let changes: Subject<KeyValueChange>;

    beforeEach(() => {
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'set', 'remove', 'getAllWithPrefix', 'onChangedWithPrefix']);
        storage.set.mockResolvedValue();
        storage.remove.mockResolvedValue();
        changes = new Subject<KeyValueChange>();
        storage.onChangedWithPrefix.mockReturnValue(changes);
        storage.get.mockResolvedValue({ password: 'app-password' } as any);
        TestBed.configureTestingModule({
            providers: [WebDavSecretStore, { provide: KeyValueStorage, useValue: storage }],
        });
        store = TestBed.inject(WebDavSecretStore);
    });

    it('reads the store once for a run of operations on one connection', async () => {
        await store.get('c1');
        await store.get('c1');
        await store.get('c1');

        expect(storage.get).toHaveBeenCalledTimes(1);
    });

    it('keeps two connections apart', async () => {
        await store.get('c1');
        await store.get('c2');

        expect(storage.get).toHaveBeenCalledTimes(2);
    });

    // A password edited in another window, or the connection deleted there.
    it('forgets a record the store says has changed', async () => {
        await store.get('c1');

        changes.next({ key: TOKEN_PREFIX + 'c1', value: { password: 'new' } });
        await store.get('c1');

        expect(storage.get).toHaveBeenCalledTimes(2);
    });

    it('serves the new password after one is written through it', async () => {
        await store.get('c1');
        storage.get.mockResolvedValue({ password: 'rotated' } as any);

        await store.put('c1', { password: 'rotated' });

        expect((await store.get('c1'))!.password).toBe('rotated');
    });

    // Null is an answer worth remembering too: a connection with no secret would
    // otherwise re-read on every operation, which is the case that hurts most.
    it('remembers that there is nothing stored', async () => {
        storage.get.mockResolvedValue(undefined);

        expect(await store.get('c1')).toBeNull();
        expect(await store.get('c1')).toBeNull();
        expect(storage.get).toHaveBeenCalledTimes(1);
    });
});
