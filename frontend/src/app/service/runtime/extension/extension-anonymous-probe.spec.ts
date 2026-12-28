import type { Mock } from 'vitest';
import { ExtensionAnonymousProbe } from './extension-anonymous-probe';

describe('ExtensionAnonymousProbe', () => {
    let adapter: ExtensionAnonymousProbe;
    let fetchSpy: Mock;

    beforeEach(() => {
        adapter = new ExtensionAnonymousProbe();
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    it('reports available as true', () => {
        expect(adapter.available).toBe(true);
    });

    it('passes the status and the three headers through, and never reads the body', async () => {
        const response = new Response(null, {
            status: 200,
            headers: {
                etag: '"abc123"',
                'content-range': 'bytes 0-0/5',
                'content-type': 'application/xml',
            },
        });
        const textSpy = vi.spyOn(response, 'text').mockImplementation(() => undefined);
        const jsonSpy = vi.spyOn(response, 'json').mockImplementation(() => undefined);
        const arrayBufferSpy = vi.spyOn(response, 'arrayBuffer').mockImplementation(() => undefined);
        fetchSpy.mockResolvedValue(response);

        const answer = await adapter.get('https://bucket.example.com/?list-type=2&max-keys=1');

        expect(answer).toEqual({
            status: 200,
            etag: '"abc123"',
            contentRange: 'bytes 0-0/5',
            contentType: 'application/xml',
        });
        expect(textSpy).not.toHaveBeenCalled();
        expect(jsonSpy).not.toHaveBeenCalled();
        expect(arrayBufferSpy).not.toHaveBeenCalled();
    });

    it('requests with no credentials and no redirect following', async () => {
        fetchSpy.mockResolvedValue(new Response(null, { status: 403 }));

        await adapter.get('https://bucket.example.com/key', { Range: 'bytes=0-0' });

        expect(fetchSpy).toHaveBeenCalledWith('https://bucket.example.com/key', expect.objectContaining({
            credentials: 'omit',
            redirect: 'manual',
            cache: 'no-store',
            headers: { Range: 'bytes=0-0' },
        }));
    });

    it('maps a fired timeout to timeout', async () => {
        // A real, short-lived AbortSignal.timeout() — not a hand-built DOMException — so the
        // assertion below is checked against what this runtime actually names a fired timeout,
        // rather than against the implementation's own assumption. The stubbed fetch call never
        // settles on its own; it only rejects once this genuine timeout fires.
        fetchSpy.mockImplementation(() => new Promise((_resolve, reject) => {
            AbortSignal.timeout(10).addEventListener('abort', (event) => {
                reject((event.target as AbortSignal).reason);
            });
        }));

        const answer = await adapter.get('https://bucket.example.com/');

        expect(answer).toEqual({ status: 0, failure: 'timeout' });
    });

    it('maps every other rejection to blocked, never network', async () => {
        fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));

        const answer = await adapter.get('https://bucket.example.com/');

        expect(answer).toEqual({ status: 0, failure: 'blocked' });
    });

    it('reads an opaque redirect as status 0, failure blocked, never followed', async () => {
        fetchSpy.mockResolvedValue({ type: 'opaqueredirect', status: 0, headers: new Headers() } as unknown as Response);

        const answer = await adapter.get('https://bucket.example.com/');

        expect(answer).toEqual({ status: 0, failure: 'blocked' });
    });

    // `Range: bytes=0-0` is a request, not a guarantee: a provider that ignores it answers 200
    // with the whole object, and dropping the response without reading it leaves the transfer
    // open until garbage collection. Best effort, so it must not disturb the answer either way.
    it('cancels the response body after reading the headers', async () => {
        const cancelSpy = vi.fn().mockResolvedValue(undefined);
        const response = {
            status: 200, type: 'basic',
            headers: new Headers({ 'content-type': 'application/xml' }),
            body: { cancel: cancelSpy },
        } as unknown as Response;
        fetchSpy.mockResolvedValue(response);

        const answer = await adapter.get('https://bucket.example.com/');

        expect(cancelSpy).toHaveBeenCalled();
        expect(answer).toEqual({ status: 200, contentType: 'application/xml' });
    });

    it('still yields the normal answer when cancelling the body rejects', async () => {
        const cancelSpy = vi.fn().mockRejectedValue(new Error('locked'));
        const response = {
            status: 200, type: 'basic',
            headers: new Headers({ 'content-type': 'application/xml' }),
            body: { cancel: cancelSpy },
        } as unknown as Response;
        fetchSpy.mockResolvedValue(response);

        const answer = await adapter.get('https://bucket.example.com/');

        expect(cancelSpy).toHaveBeenCalled();
        expect(answer).toEqual({ status: 200, contentType: 'application/xml' });
    });

    it('does not throw when the response has no body', async () => {
        const response = {
            status: 403, type: 'basic', headers: new Headers(), body: null,
        } as unknown as Response;
        fetchSpy.mockResolvedValue(response);

        const answer = await adapter.get('https://bucket.example.com/');

        expect(answer).toEqual({ status: 403 });
    });

    // The caller's signal (a subscriber that unsubscribed, a deleted connection) must stop the
    // request exactly as the internal timeout does, not merely be ignored until the timeout
    // catches up five seconds later.
    it('stops the request when the caller aborts, mapped the same as a timeout', async () => {
        fetchSpy.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject((init.signal as AbortSignal).reason));
        }));
        const controller = new AbortController();

        const pending = adapter.get('https://bucket.example.com/', undefined, controller.signal);
        controller.abort();
        const answer = await pending;

        expect(answer).toEqual({ status: 0, failure: 'timeout' });
    });

    it('never aborts on its own when no caller signal is given', async () => {
        fetchSpy.mockResolvedValue(new Response(null, { status: 403 }));

        await adapter.get('https://bucket.example.com/', undefined, undefined);

        const signal = vi.mocked(fetchSpy).mock.lastCall[1].signal as AbortSignal;
        expect(signal.aborted).toBe(false);
    });
});
