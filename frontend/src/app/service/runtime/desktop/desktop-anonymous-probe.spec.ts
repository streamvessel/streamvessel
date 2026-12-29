import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ProbeAnswer } from '../anonymous-probe';
import { DesktopAnonymousProbe } from './desktop-anonymous-probe';
import { ElectronAPI } from './electron-api';

describe('DesktopAnonymousProbe', () => {
    let getSpy: Mock;

    function install(fn: Mock, cancelFn: Mock = vi.fn()): void {
        const api: ElectronAPI = {
            storage: {} as any,
            runtime: { version: '0.1.0', storageEncrypted: true },
            updater: { onStatus: () => () => undefined, apply: async () => undefined, getStatus: async () => null, check: async () => ({ state: 'unsupported' as const }) },
            probe: { get: fn, cancel: cancelFn },
            menu: { set: () => undefined, onCommand: () => () => undefined, native: () => undefined, state: () => undefined },
            downloads: { save: async () => undefined },
            signIn: { listen: async () => '', open: async () => null, cancel: () => undefined },
            defaultApp: { open: () => Promise.resolve(), cancel: () => undefined, onProgress: () => () => undefined },
        };
        (window as any).electronAPI = api;
    }

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    function make(): DesktopAnonymousProbe {
        TestBed.configureTestingModule({ providers: [DesktopAnonymousProbe] });
        return TestBed.inject(DesktopAnonymousProbe);
    }

    it('reports available as true', () => {
        install(vi.fn().mockResolvedValue({ status: 0, failure: 'blocked' }));
        expect(make().available).toBe(true);
    });

    it('passes an answer through unchanged, headers included', async () => {
        const answer: ProbeAnswer = { status: 200, etag: '"abc"', contentType: 'application/xml' };
        getSpy = vi.fn().mockResolvedValue(answer);
        install(getSpy);

        const result = await make().get('https://bucket.example.com/', { Range: 'bytes=0-0' });

        expect(result).toEqual(answer);
        // The first argument is a correlation id this concrete mints itself — a random value,
        // not one a test can predict — so only its shape and the rest of the call are pinned.
        expect(getSpy).toHaveBeenCalledWith(expect.any(String), 'https://bucket.example.com/', { Range: 'bytes=0-0' });
    });

    it('passes a redirect status straight through, never following it itself', async () => {
        const answer: ProbeAnswer = { status: 301 };
        install(vi.fn().mockResolvedValue(answer));

        expect(await make().get('https://bucket.example.com/')).toEqual({ status: 301 });
    });

    it('passes a fired timeout through as reported by the main process', async () => {
        const answer: ProbeAnswer = { status: 0, failure: 'timeout' };
        install(vi.fn().mockResolvedValue(answer));

        expect(await make().get('https://bucket.example.com/')).toEqual({ status: 0, failure: 'timeout' });
    });

    it('maps a rejected bridge call to network', async () => {
        install(vi.fn().mockRejectedValue(new Error('IPC channel closed')));

        const result = await make().get('https://bucket.example.com/');

        expect(result).toEqual({ status: 0, failure: 'network' });
    });

    it('resolves rather than throwing when electronAPI is unavailable', async () => {
        delete (window as any).electronAPI;

        const result = await make().get('https://bucket.example.com/');

        expect(result).toEqual({ status: 0, failure: 'blocked' });
    });

    // ipcRenderer.invoke carries no cancellation of its own, so a fired signal has to name the
    // request over the separate cancel channel — with the same id `get` used, or the main
    // process would abort nothing, or the wrong request.
    it('cancels by the same id it asked with, when the caller\'s signal fires', async () => {
        let resolveGet!: (answer: ProbeAnswer) => void;
        getSpy = vi.fn().mockReturnValue(new Promise(resolve => { resolveGet = resolve; }));
        const cancelSpy = vi.fn();
        install(getSpy, cancelSpy);
        const controller = new AbortController();

        const pending = make().get('https://bucket.example.com/', undefined, controller.signal);
        controller.abort();
        resolveGet({ status: 0, failure: 'timeout' });
        await pending;

        const askedId = vi.mocked(getSpy).mock.lastCall[0];
        expect(cancelSpy).toHaveBeenCalledWith(askedId);
    });

    it('never calls cancel when the signal does not fire', async () => {
        const cancelSpy = vi.fn();
        install(vi.fn().mockResolvedValue({ status: 403 }), cancelSpy);

        await make().get('https://bucket.example.com/', undefined, new AbortController().signal);

        expect(cancelSpy).not.toHaveBeenCalled();
    });
});
