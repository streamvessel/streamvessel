import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

// Serves a built bundle as it is hosted: a file where the path names one, index.html
// otherwise. /be never arrives: fixtures/web.ts answers it in the browser.

const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.map': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
};

function isFile(file: string): boolean {
    try {
        return statSync(file).isFile();
    } catch {
        return false;
    }
}

export function serveDist(root: string, port: number): void {
    const base = path.resolve(root);
    const index = path.join(base, 'index.html');
    if (!isFile(index)) throw new Error(`${index} not found: build the web bundle first`);
    createServer((request, response) => {
        const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
        const candidate = path.join(base, pathname);
        // path.join resolves ../, so a path that escapes ends up outside base.
        const file = candidate.startsWith(base + path.sep) && isFile(candidate) ? candidate : index;
        response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
        createReadStream(file).pipe(response);
    }).listen(port, '127.0.0.1');
}

if (require.main === module) {
    const [root, port] = process.argv.slice(2);
    serveDist(root, Number(port));
}
