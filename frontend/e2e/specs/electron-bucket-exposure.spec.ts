import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { test, expect } from '../fixtures/electron-app';

/**
 * Every test of the desktop probe channel before this one (electron/main/ipc/probe.test.ts)
 * drives a hand-rolled `FetchLike` -- necessarily, since that suite runs under
 * `tsx --test` with no Electron binary to load. So nothing before this spec has run the
 * redirect case against Electron's real `net.fetch` (pinned ^31.7.7) under `redirect: 'manual'`,
 * and the desktop `AnonymousProbe` concrete's doc comment is explicit that this was still open:
 * either `net.fetch` surfaces a `3xx`'s literal status the way a Node/undici fetch does, or it
 * filters it to an opaque `status: 0` the way a page's own `fetch` does under the same option
 * (extension-anonymous-probe.ts). Both are safe downstream -- bucket-exposure.ts's
 * `refusalOrStatus` reads a literal 3xx as `unknown`/`status` and an opaque 0 as
 * `unknown`/`blocked` -- so this spec's job is only to observe which one actually happens and
 * say so, not to assert a particular answer as "correct".
 *
 * A real `http.createServer`, not a route stub: the thing under test is what Electron's main
 * process does with a real response over the wire, which a Playwright page.route mock (running
 * in the renderer's network layer, not reachable from the main-process IPC handler at all) could
 * not stand in for.
 */
type ElectronProbeAnswer = { status: number; contentType?: string; failure?: string };

/** Module-level, deliberately outside the test body: `no-conditional-in-test` flags a
 *  conditional written directly inside a `test()` callback, and this spec's whole point is to
 *  read the answer and say which of the two shapes it took, not to assert one is correct. */
function describeRedirectAnswer(answer: ElectronProbeAnswer): { expected: boolean; description: string } {
    if (answer.status === 302 && answer.failure === undefined) {
        return { expected: true, description: `literal status: ${JSON.stringify(answer)}` };
    }
    if (answer.status === 0) {
        return { expected: true, description: `opaque status: 0 (${JSON.stringify(answer)})` };
    }
    return { expected: false, description: `neither shape: ${JSON.stringify(answer)}` };
}

let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
        switch (req.url) {
            case '/public':
                res.writeHead(200, { 'Content-Type': 'application/xml' });
                res.end('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></ListBucketResult>');
                return;
            case '/private':
                res.writeHead(403, { 'Content-Type': 'application/xml' });
                res.end('<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>');
                return;
            case '/redirect':
                res.writeHead(302, { Location: 'https://elsewhere.example.com/' });
                res.end();
                return;
            default:
                res.writeHead(404);
                res.end();
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
});

test.describe('Electron probe:get IPC channel against a real net.fetch', () => {
    test('drives one real probe at a 200, a 403 and a 302, and records what net.fetch does with the redirect',
        async ({ appPage }) => {
            const probe = (path: string) => appPage.evaluate(
                ({ url }) => (window as {
                    electronAPI?: { probe?: { get(id: string, u: string): Promise<ElectronProbeAnswer> } };
                }).electronAPI.probe.get(crypto.randomUUID(), url),
                { url: `${baseUrl}${path}` },
            );

            const publicAnswer = await probe('/public');
            expect(publicAnswer).toEqual({ status: 200, contentType: 'application/xml' });

            const privateAnswer = await probe('/private');
            expect(privateAnswer.status).toBe(403);
            expect(privateAnswer.failure).toBeUndefined();

            // The open question: does net.fetch hand the redirect handler a literal 302, or an
            // opaque status: 0 the way a browser page's fetch does under redirect: 'manual'?
            // Recorded as a test annotation -- visible in the HTML report regardless of
            // pass/fail -- so the finding survives however the run is read back.
            const redirectAnswer = await probe('/redirect');
            const redirectFinding = describeRedirectAnswer(redirectAnswer);
            test.info().annotations.push({ type: 'net.fetch redirect answer', description: redirectFinding.description });
            expect(redirectFinding.expected, redirectFinding.description).toBe(true);
        });
});
