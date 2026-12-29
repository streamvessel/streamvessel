import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

/**
 * Serves a directory over loopback HTTP, as a generic update feed: latest.yml, latest-linux.yml
 * or latest-mac.yml, and the build it names. `listenOn` 0 picks a free port; an AppImage needs the one it was built for.
 */
export async function serveFeed(dir: string, listenOn = 0): Promise<{ url: string; close(): Promise<void> }> {
    const server = http.createServer((req, res) => {
        const name = decodeURIComponent(new URL(req.url ?? '/', 'http://feed').pathname.slice(1));
        const file = path.join(dir, name);
        if (!name || name.includes('..') || !fs.existsSync(file)) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'Content-Length': fs.statSync(file).size });
        fs.createReadStream(file).pipe(res);
    });
    await new Promise<void>(resolve => server.listen(listenOn, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise<void>(resolve => {
            server.close(() => resolve());
            // An updater keeps its connection alive; close() alone would wait for it to go.
            server.closeAllConnections();
        }),
    };
}
