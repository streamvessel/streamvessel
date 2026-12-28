import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Channels } from '../../shared/ipc-channels';
import { registerProbeHandlers, FetchLike } from './probe';

class FakeIpcMain {
    handlers = new Map<string, (...args: any[]) => any>();
    listeners = new Map<string, (...args: any[]) => void>();
    handle(channel: string, fn: (...args: any[]) => any) { this.handlers.set(channel, fn); }
    on(channel: string, fn: (...args: any[]) => void) { this.listeners.set(channel, fn); }
    async invoke(channel: string, ...args: any[]) { return this.handlers.get(channel)!({}, ...args); }
    emit(channel: string, ...args: any[]) { this.listeners.get(channel)!({}, ...args); }
}

class FakeHeaders {
    private readonly values: Record<string, string>;
    constructor(values: Record<string, string> = {}) {
        this.values = {};
        for (const [k, v] of Object.entries(values)) this.values[k.toLowerCase()] = v;
    }
    get(name: string): string | null {
        const key = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] : null;
    }
}

describe('registerProbeHandlers', () => {
    let ipcMain: FakeIpcMain;
    let calls: Array<{ url: string; init: Record<string, unknown> }>;

    beforeEach(() => {
        ipcMain = new FakeIpcMain();
        calls = [];
    });

    function register(fetchImpl: FetchLike, timeoutMs?: number): void {
        registerProbeHandlers(ipcMain as any, fetchImpl, timeoutMs);
    }

    // Wraps a fake response/rejection so every test can also assert what init was passed to fetch.
    function recordingFetch(impl: FetchLike): FetchLike {
        return (url, init) => {
            calls.push({ url, init });
            return impl(url, init);
        };
    }

    it('refuses a scheme that is not http or https', async () => {
        let fetchCalled = false;
        register(async () => {
            fetchCalled = true;
            throw new Error('fetch should never be called for a refused scheme');
        });
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'file:///etc/passwd');
        assert.deepStrictEqual(answer, { status: 0, failure: 'blocked' });
        assert.strictEqual(fetchCalled, false);
    });

    it('returns the status and the three headers it needs', async () => {
        register(recordingFetch(async () => ({
            status: 403,
            headers: new FakeHeaders({
                etag: '"abc123"',
                'content-range': 'bytes 0-0/500',
                'content-type': 'application/xml',
            }),
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, {
            status: 403,
            etag: '"abc123"',
            contentRange: 'bytes 0-0/500',
            contentType: 'application/xml',
        });
    });

    it('never returns a body, a final url or any other header', async () => {
        // A real Response carries far more than these three headers (and a body, and a `.url`);
        // the handler is typed to reach only `.status` and three named `.get()` calls, and this
        // pins that down at runtime rather than leaving it to the type system alone.
        register(recordingFetch(async () => ({
            status: 200,
            headers: new FakeHeaders({
                etag: '"abc123"',
                'content-range': 'bytes 0-0/500',
                'content-type': 'application/xml',
                'x-amz-request-id': 'REQ123',
                'x-amz-bucket-region': 'us-east-1',
            }),
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(
            Object.keys(answer).sort(),
            ['contentRange', 'contentType', 'etag', 'status'],
        );
    });

    // The must-have case: a real `AbortSignal.timeout()` firing, not a fabricated error object
    // standing in for the handler's own assumption about what a timeout looks like. The fake
    // `fetchImpl` never resolves on its own — it only reacts to the *injected* signal, the same
    // way a real `fetch`/`net.fetch` implementation rejects with the signal's abort reason (see
    // https://fetch.spec.whatwg.org) — and `registerProbeHandlers`'s third argument lets the test
    // use a short timeout instead of the real 5s `PROBE_TIMEOUT_MS`.
    it('maps a real AbortSignal.timeout() firing to timeout', async () => {
        // AbortSignal.timeout()'s internal timer is deliberately un-ref'd (Node's own behaviour,
        // confirmed against 22.22.2), so it does not by itself keep the event loop alive. A live
        // Electron main process always has other ref'd work (windows, other IPC handlers)
        // carrying it past that point; an isolated `node:test` run does not, and without this
        // keep-alive the whole file crashes with "Promise resolution is still pending but the
        // event loop has already resolved" the instant this becomes the only pending work.
        const keepAlive = setTimeout(() => {}, 1000);
        try {
            register(recordingFetch((_url, init) => new Promise((_resolve, reject) => {
                const signal = init.signal as AbortSignal;
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            })), 20);
            const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
            assert.deepStrictEqual(answer, { status: 0, failure: 'timeout' });
        } finally {
            clearTimeout(keepAlive);
        }
    });

    // A fabricated AbortError, for the hypothetical future path where something wired to this
    // fetchImpl aborts through a plain AbortController rather than AbortSignal.timeout() — the
    // real-signal case above is what actually exercises PROBE_TIMEOUT_MS's own rejection shape.
    it('maps a fabricated AbortError to timeout too', async () => {
        register(recordingFetch(async () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
        }));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, { status: 0, failure: 'timeout' });
    });

    it('maps a connection failure to network', async () => {
        register(recordingFetch(async () => {
            throw new TypeError('fetch failed');
        }));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, { status: 0, failure: 'network' });
    });

    // `Range: bytes=0-0` is a request, not a guarantee: a provider that ignores it answers 200
    // with the whole object, and dropping the response without reading it leaves the transfer
    // open until garbage collection. Best effort, so it must not disturb the answer either way.
    it('cancels the response body after reading the headers', async () => {
        let cancelCalls = 0;
        register(recordingFetch(async () => ({
            status: 200,
            headers: new FakeHeaders({ 'content-type': 'application/xml' }),
            body: { cancel: async () => { cancelCalls++; } },
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, { status: 200, contentType: 'application/xml' });
        assert.strictEqual(cancelCalls, 1);
    });

    it('still returns the answer when the body refuses to cancel', async () => {
        let cancelCalls = 0;
        register(recordingFetch(async () => ({
            status: 200,
            headers: new FakeHeaders({ 'content-type': 'application/xml' }),
            body: { cancel: async () => { cancelCalls++; throw new Error('locked'); } },
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, { status: 200, contentType: 'application/xml' });
        assert.strictEqual(cancelCalls, 1);
    });

    it('does not throw when the response has no body', async () => {
        register(recordingFetch(async () => ({
            status: 403,
            headers: new FakeHeaders({}),
            body: null,
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        assert.deepStrictEqual(answer, { status: 403 });
    });

    it('does not follow a redirect', async () => {
        register(recordingFetch(async () => ({
            status: 302,
            headers: new FakeHeaders({ location: 'https://elsewhere.example.com/' }),
        })));
        const answer = await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');

        assert.strictEqual(calls[0].init.redirect, 'manual');

        // This fake cannot settle whether Electron's real `net.fetch` surfaces a 3xx's literal
        // status under `redirect: 'manual'` or filters it to an opaque `status: 0` the way a
        // page's `fetch` does under the same option (see extension-anonymous-probe.ts) — that is
        // the open question the design spec names for a later end-to-end task. This fake is
        // written to pass the status straight through, so the handler does too: no `failure` is
        // synthesized for a 3xx, it is read like any other status. Either real answer is safe
        // downstream: a literal 3xx reads `unknown`/`status` in bucket-exposure.ts's
        // `refusalOrStatus`, and an opaque `status: 0` reads `unknown`/`blocked`.
        assert.deepStrictEqual(answer, { status: 302 });
    });

    // ipcRenderer.invoke carries no cancellation of its own, so a caller that wants to stop
    // waiting — the desktop AnonymousProbe concrete, on an AbortSignal it was handed — sends the
    // same id over Channels.ProbeCancel instead. This is the must-have case: a real
    // AbortController.abort() reaching the fetch's own signal, not a fabricated rejection.
    it('cancelling by id aborts that request', async () => {
        const keepAlive = setTimeout(() => {}, 1000);
        try {
            register(recordingFetch((_url, init) => new Promise((_resolve, reject) => {
                const signal = init.signal as AbortSignal;
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            })));
            const pending = ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
            ipcMain.emit(Channels.ProbeCancel, 'req-1');
            const answer = await pending;
            assert.deepStrictEqual(answer, { status: 0, failure: 'timeout' });
        } finally {
            clearTimeout(keepAlive);
        }
    });

    it('cancelling an id that never asked, or one that already answered, is a harmless no-op', async () => {
        register(recordingFetch(async () => ({ status: 403, headers: new FakeHeaders() })));
        await ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');

        // Neither call throws: 'req-2' was never in flight, and 'req-1' has already settled and
        // been dropped from the in-flight map.
        ipcMain.emit(Channels.ProbeCancel, 'req-2');
        ipcMain.emit(Channels.ProbeCancel, 'req-1');
    });

    it('cancelling one request never touches another in flight under a different id', async () => {
        register(recordingFetch((url, init) => new Promise((resolve, reject) => {
            const signal = init.signal as AbortSignal;
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            if (url === 'https://other.example.com/') {
                resolve({ status: 403, headers: new FakeHeaders() });
            }
        })));
        const cancelled = ipcMain.invoke(Channels.ProbeGet, 'req-1', 'https://bucket.example.com/');
        const untouched = ipcMain.invoke(Channels.ProbeGet, 'req-2', 'https://other.example.com/');

        ipcMain.emit(Channels.ProbeCancel, 'req-1');

        assert.deepStrictEqual(await cancelled, { status: 0, failure: 'timeout' });
        assert.deepStrictEqual(await untouched, { status: 403 });
    });
});
