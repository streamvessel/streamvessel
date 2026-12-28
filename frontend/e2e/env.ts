import { createHash } from 'node:crypto';
import path from 'node:path';

// Below Linux's ephemeral range (32768+) and Windows' (49152+), in blocks of 4.
const RANGE_START = 20000;
const BLOCK_COUNT = 2500;
/** Exported so a test can count the derived ports against it rather than against a
 *  copy of the number, which is what made the previous block-boundary check a
 *  tautology: it read the one port it already knew was `base + 3`. */
export const BLOCK_SIZE = 4;

export const CHECKOUT_ROOT = path.resolve(__dirname, '..');

function deriveBlock(checkoutPath: string): { project: string; base: number } {
    // win32 paths are case-insensitive; elsewhere case distinguishes real checkouts.
    const key = process.platform === 'win32' ? checkoutPath.toLowerCase() : checkoutPath;
    const digest = createHash('sha1').update(key).digest();
    return {
        project: `sv-e2e-${digest.toString('hex').slice(0, 8)}`,
        base: RANGE_START + (digest.readUInt16BE(0) % BLOCK_COUNT) * BLOCK_SIZE,
    };
}

// Number() also accepts hex ('0x2710') and exponential ('1e4') notation.
function parsePlainInt(raw: string): number | null {
    const trimmed = raw.trim();
    return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

function resolvePortBase(env: NodeJS.ProcessEnv, derived: number): number {
    const raw = env['E2E_PORT_BASE'];
    if (!raw) {
        return derived;
    }
    const base = parsePlainInt(raw);
    if (base === null || base < 1024 || base > 65532 || base % BLOCK_SIZE !== 0) {
        throw new Error(
            `E2E_PORT_BASE must be an integer multiple of ${BLOCK_SIZE} between 1024 and 65532, got "${raw}"`,
        );
    }
    return base;
}

function resolveWebPort(env: NodeJS.ProcessEnv, base: number): number {
    const raw = env['E2E_WEB_PORT'];
    if (!raw) {
        return base + 2;
    }
    const port = parsePlainInt(raw);
    if (port === null || port < 1024 || port > 65535) {
        throw new Error(`E2E_WEB_PORT must be an integer between 1024 and 65535, got "${raw}"`);
    }
    return port;
}

export interface E2eEnv {
    project: string;
    ministackPort: number;
    vhostStubPort: number;
    webServerPort: number;
    webdavPort: number;
}

/** Every port this derives, so a test can check the set rather than naming them one by
 *  one — a fifth added to the interface and forgotten here is then a compile error. */
export function portsOf(all: E2eEnv): number[] {
    return [all.ministackPort, all.vhostStubPort, all.webServerPort, all.webdavPort];
}

export function resolveAll(checkoutPath: string, env: NodeJS.ProcessEnv): E2eEnv {
    const block = deriveBlock(checkoutPath);
    const portBase = resolvePortBase(env, block.base);
    return {
        project: block.project,
        ministackPort: portBase,
        vhostStubPort: portBase + 1,
        webServerPort: resolveWebPort(env, portBase),
        // The fourth and last slot in the block; BLOCK_SIZE would have to grow for a fifth.
        webdavPort: portBase + 3,
    };
}

const ALL = resolveAll(CHECKOUT_ROOT, process.env);

export const COMPOSE_PROJECT = ALL.project;
export const MINISTACK_PORT = ALL.ministackPort;
export const VHOST_STUB_PORT = ALL.vhostStubPort;
export const WEB_SERVER_PORT = ALL.webServerPort;
export const WEBDAV_PORT = ALL.webdavPort;
