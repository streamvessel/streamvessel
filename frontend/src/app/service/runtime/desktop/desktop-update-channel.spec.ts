import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, firstValueFrom, take } from 'rxjs';
import { KeyValueChange, KeyValueStorage } from '../key-value-storage';
import { DesktopUpdateChannel } from './desktop-update-channel';
import { ElectronAPI, UpdaterStatusEvent } from './electron-api';
import { UpdateCheckOutcome } from '../update-channel';
import { fromInsideZone, fromOutsideZone } from '../testing/outside-zone';

class FakeKeyValueStorage extends KeyValueStorage {
    private store = new Map<string, unknown>();
    async get<T>(k: string): Promise<T | undefined> { return this.store.get(k) as T | undefined; }
    async set(k: string, v: unknown): Promise<void> { this.store.set(k, v); }
    async remove(k: string): Promise<void> { this.store.delete(k); }
    async getAllWithPrefix(): Promise<Record<string, unknown>> { return {}; }
    onChangedWithPrefix(_prefix: string) { return new Subject<KeyValueChange>(); }
    raw() { return this.store; }
}

describe('DesktopUpdateChannel', () => {
    let api: ElectronAPI;
    let emit: (event: UpdaterStatusEvent) => void;
    let storage: FakeKeyValueStorage;
    // What the main process has already latched when the service is constructed.
    let latched: UpdaterStatusEvent | null;
    let command: (id: string) => void;
    let checkOutcome: UpdateCheckOutcome;

    beforeEach(() => {
        let handler: ((e: UpdaterStatusEvent) => void) | null = null;
        emit = (event) => handler?.(event);
        latched = null;
        command = () => undefined;
        checkOutcome = { state: 'current', version: '0.1.0' };
        api = {
            storage: {} as any,
            runtime: { version: '0.1.0', storageEncrypted: true },
            updater: {
                onStatus: (cb) => { handler = cb; return () => { handler = null; }; },
                apply: async () => undefined,
                getStatus: async () => latched,
                check: async () => checkOutcome,
            },
            probe: { get: async () => ({ status: 0, failure: 'blocked' }), cancel: () => undefined },
            menu: {
                set: () => undefined,
                onCommand: (cb) => { command = cb; return () => { command = () => undefined; }; },
                native: () => undefined,
                state: () => undefined,
            },
            downloads: { save: async () => undefined },
            signIn: { listen: async () => '', open: async () => null, cancel: () => undefined },
            defaultApp: { open: () => Promise.resolve(), cancel: () => undefined, onProgress: () => () => undefined },
        };
        (window as any).electronAPI = api;
        storage = new FakeKeyValueStorage();
        TestBed.configureTestingModule({
            providers: [
                DesktopUpdateChannel,
                { provide: KeyValueStorage, useValue: storage },
            ],
        });
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    // A failed download is the user's to know; a failed check (offline) is the log's.
    it('reports download failures and not check failures', () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        const seen: string[] = [];
        ch.downloadFailures$().subscribe(m => seen.push(m));
        emit({ state: 'error', message: 'net::ERR_INTERNET_DISCONNECTED', during: 'check' });
        emit({ state: 'error', message: 'sha512 checksum mismatch', during: 'download' });
        expect(seen).toEqual(['sha512 checksum mismatch']);
    });

    it('replays a latched download but not a latched failure, which every reload would repeat', async () => {
        latched = { state: 'error', message: 'sha512 checksum mismatch', during: 'download' };
        const ch = TestBed.inject(DesktopUpdateChannel);
        const seen: string[] = [];
        ch.downloadFailures$().subscribe(m => seen.push(m));
        await new Promise(resolve => setTimeout(resolve));
        expect(seen).toEqual([]);
    });

    // Outside it, the banner and the toast would wait for something else to run change detection.
    it('emits updater events inside the Angular zone', () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        const seen: boolean[] = [];
        fromInsideZone(() => {
            ch.storageChanges$().subscribe(() => seen.push(NgZone.isInAngularZone()));
            ch.downloadFailures$().subscribe(() => seen.push(NgZone.isInAngularZone()));
        });
        fromOutsideZone(() => emit({ state: 'downloaded', version: '0.2.0' }));
        fromOutsideZone(() => emit({ state: 'error', message: 'sha512 checksum mismatch', during: 'download' }));
        expect(seen).toEqual([true, true]);
    });

    it('turns Help › Check for Updates into a check request, and nothing else', () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        let requests = 0;
        const sub = ch.checkRequests$().subscribe(() => requests++);
        command('rename');
        command('check-for-updates');
        expect(requests).toBe(1);
        sub.unsubscribe();
        command('check-for-updates');
        expect(requests).toBe(1);
    });

    it('asks the main process for a check', async () => {
        checkOutcome = { state: 'available', version: '0.2.0' };
        expect(await TestBed.inject(DesktopUpdateChannel).checkNow()).toEqual({ state: 'available', version: '0.2.0' });
    });

    it('reports isAvailable when electronAPI is present', () => {
        expect(TestBed.inject(DesktopUpdateChannel).isAvailable()).toBe(true);
    });

    it('persists an UpdateState on downloaded events and getStoredUpdate returns it', async () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        emit({ state: 'downloaded', version: '0.2.0' });
        // give the async write a microtask
        await Promise.resolve();
        await Promise.resolve();
        const got = await firstValueFrom(ch.getStoredUpdate());
        expect(got?.version).toBe('0.2.0');
        expect(typeof got?.detectedAt).toBe('number');
    });

    // The main process starts checking before this window exists, so an
    // 'update-downloaded' that fired pre-construction is only reachable via the
    // latch — without the replay it would be lost until the next 6h check.
    it('picks up a status the main process latched before construction', async () => {
        latched = { state: 'downloaded', version: '0.9.9' };
        const ch = TestBed.inject(DesktopUpdateChannel);
        await Promise.resolve();
        await Promise.resolve();
        const got = await firstValueFrom(ch.getStoredUpdate());
        expect(got?.version).toBe('0.9.9');
    });

    it('ignores a latched non-downloaded status', async () => {
        latched = { state: 'checking' };
        const ch = TestBed.inject(DesktopUpdateChannel);
        await Promise.resolve();
        await Promise.resolve();
        expect(await firstValueFrom(ch.getStoredUpdate())).toBeNull();
    });

    it('does not persist an UpdateState on checking events', async () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        emit({ state: 'checking' });
        await Promise.resolve();
        expect(await firstValueFrom(ch.getStoredUpdate())).toBeNull();
    });

    it('storageChanges$ emits on downloaded events', async () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        const seenP = firstValueFrom(ch.storageChanges$().pipe(take(1)));
        emit({ state: 'downloaded', version: '0.3.0' });
        const seen = await seenP;
        expect(seen?.version).toBe('0.3.0');
    });

    it('offers an update to download by hand as soon as it is found, and stores it as such', async () => {
        latched = { state: 'available', version: '0.4.0', manual: true };
        const ch = TestBed.inject(DesktopUpdateChannel);
        const seen = await firstValueFrom(ch.storageChanges$().pipe(take(1)));
        expect(seen).toMatchObject({ version: '0.4.0', manual: true });
        expect(await firstValueFrom(ch.getStoredUpdate())).toMatchObject({ version: '0.4.0', manual: true });
    });

    it('waits for the download of an update the app installs itself', async () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        emit({ state: 'available', version: '0.4.0' });
        await Promise.resolve();
        expect(await firstValueFrom(ch.getStoredUpdate())).toBeNull();
    });

    it('markReopenAfterUpdate persists a flag via KeyValueStorage', async () => {
        await TestBed.inject(DesktopUpdateChannel).markReopenAfterUpdate('https://example.com');
        const got = await storage.get<{
            url: string;
            requestedAt: number;
        }>('reopenAfterUpdate');
        expect(got?.url).toBe('https://example.com');
        expect(typeof got?.requestedAt).toBe('number');
    });

    it('consumePostUpdateToast reads + clears the toast flag (respects TTL and shape)', async () => {
        const ch = TestBed.inject(DesktopUpdateChannel);
        await storage.set('updateAppliedToast', { version: '0.2.0', writtenAt: Date.now() });
        const got = await firstValueFrom(ch.consumePostUpdateToast(60_000));
        expect(got?.version).toBe('0.2.0');
        expect(await storage.get('updateAppliedToast')).toBeUndefined();
    });
});
