import type { Mock } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { ExtensionUpdateChannel } from './extension-update-channel';
import { FakeKeyValueStorage } from '../testing/fake-key-value-storage';

describe('ExtensionUpdateChannel', () => {
    let channel: ExtensionUpdateChannel;
    let storageSet: Mock;
    let requestUpdateCheck: Mock;
    let originalChrome: any;
    let storage: FakeKeyValueStorage;

    beforeEach(() => {
        originalChrome = (globalThis as any).chrome;
        storageSet = vi.fn();
        requestUpdateCheck = vi.fn();
        (globalThis as any).chrome = {
            runtime: { requestUpdateCheck, lastError: undefined },
            storage: { local: { set: storageSet } }
        };
        storage = new FakeKeyValueStorage();
        channel = new ExtensionUpdateChannel(storage);
        vi.spyOn(channel, 'isAvailable').mockReturnValue(true);
    });

    afterEach(() => {
        (globalThis as any).chrome = originalChrome;
    });

    function invokeCb(...args: any[]): void {
        const cb = vi.mocked(requestUpdateCheck).mock.lastCall[0] as (...a: any[]) => void;
        cb(...args);
    }

    it('passes a callback to chrome.runtime.requestUpdateCheck (works on Chrome 88+ pre-Promise builds)', () => {
        channel.requestUpdateCheck();
        expect(requestUpdateCheck).toHaveBeenCalledTimes(1);
        const args = vi.mocked(requestUpdateCheck).mock.lastCall;
        expect(args.length).toBe(1);
        expect(typeof args[0]).toBe('function');
    });

    it('writes extensionUpdate flag when callback fires with status=update_available', () => {
        channel.requestUpdateCheck();
        invokeCb('update_available', { version: '1.4.1' });

        expect(storageSet).toHaveBeenCalledTimes(1);
        const arg = vi.mocked(storageSet).mock.lastCall[0];
        expect(arg.extensionUpdate.available).toBe(true);
        expect(arg.extensionUpdate.version).toBe('1.4.1');
        expect(typeof arg.extensionUpdate.detectedAt).toBe('number');
    });

    it('does not write storage when callback fires with status=no_update', () => {
        channel.requestUpdateCheck();
        invokeCb('no_update');
        expect(storageSet).not.toHaveBeenCalled();
    });

    it('does not write storage when callback fires with status=throttled', () => {
        channel.requestUpdateCheck();
        invokeCb('throttled');
        expect(storageSet).not.toHaveBeenCalled();
    });

    it('logs and does not write storage when chrome.runtime.lastError is set', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        (globalThis as any).chrome.runtime.lastError = { message: 'Throttled' };

        channel.requestUpdateCheck();
        invokeCb('throttled');

        expect(storageSet).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalled();
    });

    it('swallows synchronous throws from chrome.runtime.requestUpdateCheck', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        requestUpdateCheck.mockImplementation(() => {
            throw new Error('API not available');
        });

        expect(() => channel.requestUpdateCheck()).not.toThrow();
        expect(storageSet).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalled();
    });

    it('reports the stored update key alone, read through KeyValueStorage', () => {
        const seen: unknown[] = [];
        channel.storageChanges$().subscribe(state => seen.push(state));
        storage.changes$.next({ key: 'extensionUpdate_reported', value: 'x' });
        storage.changes$.next({ key: 'extensionUpdate', value: { available: true, version: '1.4.1', detectedAt: 1 } });
        storage.changes$.next({ key: 'extensionUpdate', value: undefined });
        expect(seen).toEqual([{ version: '1.4.1', detectedAt: 1 }, null]);
    });

    it('shows the post-update toast once, and only while it is fresh', async () => {
        storage.store.set('updateAppliedToast', { version: '1.4.1', writtenAt: Date.now() });
        expect(await firstValueFrom(channel.consumePostUpdateToast(60_000))).toEqual({ version: '1.4.1' });
        expect(await firstValueFrom(channel.consumePostUpdateToast(60_000))).toBeNull();

        storage.store.set('updateAppliedToast', { version: '1.4.1', writtenAt: Date.now() - 120_000 });
        expect(await firstValueFrom(channel.consumePostUpdateToast(60_000))).toBeNull();
        expect(storage.store.has('updateAppliedToast')).toBe(false);
    });
});
