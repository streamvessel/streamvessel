import type { MockedObject } from 'vitest';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { EMPTY, Observable, Subject, defer, map, of } from 'rxjs';
import { ExtensionUpdateService } from './extension-update.service';
import { RuntimeInfo } from './runtime/runtime-info';
import { UpdateChannel, UpdateState } from './runtime/update-channel';
import { AnalyticsService } from './analytics.service';
import { AppMessagesService } from './app-messages.service';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';
import { spyObj } from '../../testing/spy-obj';

describe('ExtensionUpdateService', () => {
    let analytics: MockedObject<AnalyticsService>;
    let channel: MockedObject<UpdateChannel>;
    let runtimeInfo: MockedObject<RuntimeInfo>;
    let appMessages: MockedObject<AppMessagesService>;
    let storageChanges$: Subject<UpdateState | null>;
    let storage: FakeKeyValueStorage;

    // Each call models one Angular bootstrap — i.e. one extension tab. `storage`
    // is not reset between calls, standing in for chrome.storage.local.
    function createService(opts: {
        available: boolean;
        initialState?: UpdateState | null;
        /** The stored read, when it should answer later than `of(initialState)` does. */
        stored?: Observable<UpdateState | null>;
    } = { available: true, initialState: null }): ExtensionUpdateService {
        channel.isAvailable.mockReturnValue(opts.available);
        channel.getStoredUpdate.mockReturnValue(opts.stored ?? of(opts.initialState ?? null));
        channel.storageChanges$.mockReturnValue(storageChanges$.asObservable());
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                ExtensionUpdateService,
                { provide: UpdateChannel, useValue: channel },
                { provide: RuntimeInfo, useValue: runtimeInfo },
                { provide: AnalyticsService, useValue: analytics },
                { provide: AppMessagesService, useValue: appMessages },
                { provide: KeyValueStorage, useValue: storage }
            ]
        });
        return TestBed.inject(ExtensionUpdateService);
    }

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', [
            'trackExtensionUpdateAvailable', 'trackExtensionUpdateApplied', 'trackExtensionUpdateDismissed', 'trackExtensionUpdateReopened'
        ]);
        channel = spyObj<UpdateChannel>('UpdateChannel', [
            'isAvailable', 'getStoredUpdate', 'storageChanges$', 'requestUpdateCheck', 'markReopenAfterUpdate', 'consumePostUpdateToast',
            'checkRequests$', 'checkNow', 'downloadFailures$'
        ]);
        runtimeInfo = spyObj<RuntimeInfo>('RuntimeInfo', ['getVersion', 'applyUpdate']);
        appMessages = spyObj<AppMessagesService>('AppMessagesService', ['showSuccess', 'showInfo', 'showWarn']);
        storageChanges$ = new Subject<UpdateState | null>();
        storage = new FakeKeyValueStorage();

        channel.markReopenAfterUpdate.mockReturnValue(Promise.resolve());
        channel.consumePostUpdateToast.mockReturnValue(of(null));
        channel.checkRequests$.mockReturnValue(EMPTY);
        channel.downloadFailures$.mockReturnValue(EMPTY);
    });

    describe('a check the user asked for', () => {
        it('runs on each request and reports being up to date', fakeAsync(() => {
            const requests$ = new Subject<void>();
            channel.checkRequests$.mockReturnValue(requests$);
            channel.checkNow.mockResolvedValue({ state: 'current', version: '0.1.0' });
            createService();
            requests$.next();
            tick();
            expect(channel.checkNow).toHaveBeenCalledTimes(1);
            expect(appMessages.showSuccess).toHaveBeenCalledWith('Stream Vessel is up to date (v0.1.0).');
        }));

        it('brings back a banner dismissed earlier when it finds an update', fakeAsync(() => {
            const service = createService({ available: true, initialState: { version: '0.2.0', detectedAt: 1 } });
            let last: UpdateState | null = null;
            service.updateAvailable$.subscribe(v => last = v);
            service.dismissForSession();
            tick();
            expect(last).toBeNull();

            channel.checkNow.mockResolvedValue({ state: 'available', version: '0.2.0' });
            void service.checkNow();
            tick();
            expect(appMessages.showInfo).toHaveBeenCalledWith(expect.stringContaining('Downloading Stream Vessel v0.2.0'));
            expect(last?.version).toBe('0.2.0');
        }));

        it('does not claim to download an update the user downloads', fakeAsync(() => {
            const service = createService();
            channel.checkNow.mockResolvedValue({ state: 'available', version: '0.2.0', manual: true });
            void service.checkNow();
            tick();
            expect(appMessages.showInfo).toHaveBeenCalledWith('Stream Vessel v0.2.0 is ready to download.');
        }));

        it('says why it could not check', fakeAsync(() => {
            const service = createService();
            channel.checkNow.mockResolvedValue({ state: 'error', message: 'ENOTFOUND github.com' });
            void service.checkNow();
            tick();
            expect(appMessages.showWarn).toHaveBeenCalledWith('Could not check for updates: ENOTFOUND github.com', 10_000);

            channel.checkNow.mockResolvedValue({ state: 'unsupported' });
            void service.checkNow();
            tick();
            expect(appMessages.showInfo).toHaveBeenCalledWith('Only the installed app checks for updates.');
        }));
    });

    it('reports an update that failed to download', fakeAsync(() => {
        const failures$ = new Subject<string>();
        channel.downloadFailures$.mockReturnValue(failures$);
        createService();
        failures$.next('sha512 checksum mismatch');
        expect(appMessages.showWarn).toHaveBeenCalledWith(expect.stringContaining('sha512 checksum mismatch'), 15_000);
    }));

    it('emits null when channel is not available (web build)', fakeAsync(() => {
        const service = createService({ available: false });
        let last: any = 'unset';
        service.updateAvailable$.subscribe(v => last = v);
        tick();
        expect(last).toBeNull();
        expect(channel.requestUpdateCheck).not.toHaveBeenCalled();
    }));

    it('kicks off requestUpdateCheck on init when channel is available', fakeAsync(() => {
        createService({ available: true });
        tick();
        expect(channel.requestUpdateCheck).toHaveBeenCalledTimes(1);
    }));

    it('emits initial state read from storage', fakeAsync(() => {
        const initial: UpdateState = { version: '1.2.3', detectedAt: 1000 };
        const service = createService({ available: true, initialState: initial });
        let last: UpdateState | null = null;
        service.updateAvailable$.subscribe(v => last = v);
        tick();
        expect(last).toEqual(initial);
    }));

    it('emits null when storage has no update', fakeAsync(() => {
        const service = createService({ available: true, initialState: null });
        let last: any = 'unset';
        service.updateAvailable$.subscribe(v => last = v);
        tick();
        expect(last).toBeNull();
    }));

    it('keeps a live change when the stored read answers after it', fakeAsync(() => {
        const stored = new Subject<UpdateState | null>();
        const service = createService({ available: true, stored });
        let last: UpdateState | null = null;
        service.updateAvailable$.subscribe(v => last = v);

        storageChanges$.next({ version: '2.0.0', detectedAt: 2000 });
        stored.next(null);
        tick();

        expect(last).toEqual({ version: '2.0.0', detectedAt: 2000 });
    }));

    it('keeps a live removal when the stored read answers after it', fakeAsync(() => {
        const stored = new Subject<UpdateState | null>();
        const service = createService({ available: true, stored });
        let last: UpdateState | null | 'unset' = 'unset';
        service.updateAvailable$.subscribe(v => last = v);

        storageChanges$.next(null);
        stored.next({ version: '2.0.0', detectedAt: 2000 });
        tick();

        expect(last).toBeNull();
    }));

    it('reacts to storage changes pushed by the channel', fakeAsync(() => {
        const service = createService({ available: true, initialState: null });
        const emissions: (UpdateState | null)[] = [];
        service.updateAvailable$.subscribe(v => emissions.push(v));
        tick();

        storageChanges$.next({ version: '2.0.0', detectedAt: 2000 });
        tick();

        expect(emissions[emissions.length - 1]).toEqual({ version: '2.0.0', detectedAt: 2000 });
    }));

    it('fires trackExtensionUpdateAvailable once per version within a bootstrap', fakeAsync(() => {
        const service = createService({ available: true, initialState: null });
        service.updateAvailable$.subscribe();
        tick();

        storageChanges$.next({ version: '2.0.0', detectedAt: 2000 });
        tick();
        storageChanges$.next({ version: '2.0.0', detectedAt: 2500 });
        tick();
        storageChanges$.next({ version: '2.0.1', detectedAt: 3000 });
        tick();

        expect(vi.mocked(analytics.trackExtensionUpdateAvailable).mock.calls).toEqual([['2.0.0'], ['2.0.1']]);
    }));

    it('does not re-fire for a version already reported in an earlier bootstrap', fakeAsync(() => {
        const pending: UpdateState = { version: '2.0.0', detectedAt: 2000 };
        for (let tab = 0; tab < 4; tab++) {
            createService({ available: true, initialState: pending }).updateAvailable$.subscribe();
            tick();
        }

        expect(analytics.trackExtensionUpdateAvailable).toHaveBeenCalledTimes(1);
        expect(analytics.trackExtensionUpdateAvailable).toHaveBeenCalledWith('2.0.0');
    }));

    it('fires again when a newer version turns up in a later bootstrap', fakeAsync(() => {
        createService({ available: true, initialState: { version: '2.0.0', detectedAt: 2000 } })
            .updateAvailable$.subscribe();
        tick();
        createService({ available: true, initialState: { version: '2.0.1', detectedAt: 3000 } })
            .updateAvailable$.subscribe();
        tick();

        expect(vi.mocked(analytics.trackExtensionUpdateAvailable).mock.calls).toEqual([['2.0.0'], ['2.0.1']]);
    }));

    it('applyUpdate fires analytics, writes the reopen flag, then calls runtimeInfo.applyUpdate', fakeAsync(() => {
        const initial: UpdateState = { version: '1.2.3', detectedAt: 1000 };
        const service = createService({ available: true, initialState: initial });
        service.updateAvailable$.subscribe();
        tick();

        void service.applyUpdate();
        tick();

        expect(analytics.trackExtensionUpdateApplied).toHaveBeenCalledWith('1.2.3');
        expect(channel.markReopenAfterUpdate).toHaveBeenCalledTimes(1);
        expect(channel.markReopenAfterUpdate).toHaveBeenCalledWith(window.location.href);
        expect(runtimeInfo.applyUpdate).toHaveBeenCalledTimes(1);
    }));

    it('applyUpdate only opens the download page for an update the user installs', fakeAsync(() => {
        const service = createService({ available: true, initialState: { version: '1.2.3', detectedAt: 1000, manual: true } });
        tick();
        void service.applyUpdate();
        tick();

        expect(runtimeInfo.applyUpdate).toHaveBeenCalledTimes(1);
        expect(channel.markReopenAfterUpdate).not.toHaveBeenCalled();
        expect(analytics.trackExtensionUpdateApplied).not.toHaveBeenCalled();
    }));

    it('applyUpdate is a no-op when no update is available', fakeAsync(() => {
        const service = createService({ available: true, initialState: null });
        service.updateAvailable$.subscribe();
        tick();

        void service.applyUpdate();
        tick();

        expect(analytics.trackExtensionUpdateApplied).not.toHaveBeenCalled();
        expect(channel.markReopenAfterUpdate).not.toHaveBeenCalled();
        expect(runtimeInfo.applyUpdate).not.toHaveBeenCalled();
    }));

    it('dismissForSession hides the banner state and fires analytics', fakeAsync(() => {
        const initial: UpdateState = { version: '1.2.3', detectedAt: 1000 };
        // Both tabs read the stored update from the one shared store, as the channel does.
        storage.store.set('extensionUpdate', initial);
        const storedUpdate = () => defer(() => storage.get<UpdateState>('extensionUpdate')).pipe(map(s => s ?? null));
        const service = createService({ available: true, stored: storedUpdate() });
        const emissions: (UpdateState | null)[] = [];
        service.updateAvailable$.subscribe(v => emissions.push(v));
        tick();

        service.dismissForSession();
        tick();

        expect(analytics.trackExtensionUpdateDismissed).toHaveBeenCalledWith('1.2.3');
        expect(emissions[emissions.length - 1]).toBeNull();
        // "Later" is for this tab only: the stored update stays, so the next tab or a
        // reload shows the banner again.
        expect.soft(storage.store.get('extensionUpdate')).toEqual(initial);
        const next: (UpdateState | null)[] = [];
        createService({ available: true, stored: storedUpdate() }).updateAvailable$.subscribe(v => next.push(v));
        tick();
        expect.soft(next[next.length - 1]).toEqual(initial);
    }));

    it('dismissed state suppresses subsequent storage updates within the session', fakeAsync(() => {
        const service = createService({ available: true, initialState: null });
        const emissions: (UpdateState | null)[] = [];
        service.updateAvailable$.subscribe(v => emissions.push(v));
        tick();

        storageChanges$.next({ version: '2.0.0', detectedAt: 2000 });
        tick();
        service.dismissForSession();
        tick();
        storageChanges$.next({ version: '2.0.1', detectedAt: 3000 });
        tick();

        expect(emissions[emissions.length - 1]).toBeNull();
    }));

    it('shows post-update toast when channel yields a fresh toast entry on construction', fakeAsync(() => {
        channel.consumePostUpdateToast.mockReturnValue(of({ version: '1.3.0' }));

        createService({ available: true, initialState: null });
        tick();

        expect(channel.consumePostUpdateToast).toHaveBeenCalledWith(60_000);
        expect(appMessages.showSuccess).toHaveBeenCalledWith('Stream Vessel updated to v1.3.0');
        expect(analytics.trackExtensionUpdateReopened).toHaveBeenCalledWith('1.3.0');
    }));

    it('skips post-update toast when channel yields null', fakeAsync(() => {
        channel.consumePostUpdateToast.mockReturnValue(of(null));

        createService({ available: true, initialState: null });
        tick();

        expect(channel.consumePostUpdateToast).toHaveBeenCalledWith(60_000);
        expect(appMessages.showSuccess).not.toHaveBeenCalled();
        expect(analytics.trackExtensionUpdateReopened).not.toHaveBeenCalled();
    }));

    it('does not call consumePostUpdateToast when channel is unavailable (web build)', fakeAsync(() => {
        createService({ available: false });
        tick();

        expect(channel.consumePostUpdateToast).not.toHaveBeenCalled();
        expect(appMessages.showSuccess).not.toHaveBeenCalled();
    }));
});
