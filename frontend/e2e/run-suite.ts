import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { compose } from './compose';
import { CHECKOUT_ROOT, COMPOSE_PROJECT, MINISTACK_PORT, VHOST_STUB_PORT } from './env';

// shell: true — `pnpm` is a .CMD on Windows and Node refuses to spawn one without a shell.
// The shell re-splits args, so keep every one space-free: pass paths relative to cwd.
export function run(cmd: string, args: string[]): number {
    const result = spawnSync(cmd, args, { stdio: 'inherit', shell: true, cwd: CHECKOUT_ROOT }); // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true
    return result.status ?? 1;
}

function bindRejected(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const server = net.createServer();
        // EACCES too: Hyper-V/WSL2 reserve blocks inside the derived 20000-29996 band.
        server.once('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'EADDRINUSE' || err.code === 'EACCES'));
        server.once('listening', () => server.close(() => resolve(false)));
        server.listen(port, '127.0.0.1');
    });
}

function acceptsConnection(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const socket = net.connect({ port, host: '127.0.0.1' });
        socket.setTimeout(500);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.once('error', () => resolve(false));
    });
}

// Windows: a 127.0.0.1 bind succeeds alongside the 0.0.0.0 publish Docker already holds.
async function portInUse(port: number): Promise<boolean> {
    return await bindRejected(port) || await acceptsConnection(port);
}

async function preflight(ports: [string, number][]): Promise<boolean> {
    for (const [name, port] of ports) {
        if (await portInUse(port)) {
            console.error(`[e2e] port ${port} (${name}) is unavailable — another checkout's run, an `
                + `unrelated service, or an OS-reserved range. Set E2E_PORT_BASE to move this checkout's block.`);
            return false;
        }
    }
    return true;
}

export interface SuiteOptions {
    /** Passed to `playwright test` through a shell, so none may contain a space. */
    args?: string[];
    /** Builds the extension first; false reuses `dist/extension`. */
    build?: boolean;
    /** The one compose service the suite talks to, and the host ports it needs free. */
    service?: string;
    ports?: [string, number][];
}

/**
 * Runs one Playwright config against this checkout's containers and the extension build: resets
 * the containers a killed run may have left, checks the ports, starts the suite's one service
 * while the extension builds, runs, and tears the project down whatever happens.
 *
 * Teardown is the whole project, and so is the reset. So two Docker suites do NOT run at once in
 * one checkout; they also share `dist/extension-e2e`. Run them in separate checkouts (each derives
 * its own project name and port block) or one after the other, as CI does with separate jobs.
 */
export async function runSuite(config: string, {
    args = [], build = true, service = 'ministack',
    ports = [['MiniStack', MINISTACK_PORT], ['bucket-vhost stub', VHOST_STUB_PORT]],
}: SuiteOptions = {}): Promise<number> {
    console.log(`[e2e] project ${COMPOSE_PROJECT} — ${ports.map(([name, port]) => `${name} :${port}`).join(', ')}`);

    // Reset before preflight: a container left by a killed run is holding the ports.
    if (compose(['down', '-v']) !== 0) {
        return 1;
    }
    if (!await preflight(ports)) {
        return 1;
    }

    try {
        // Named, not the whole file: a suite does not pay to start a service it never talks to.
        // Started without waiting, so it comes up while the extension builds.
        if (compose(['up', '-d', service]) !== 0) {
            return 1;
        }
        if (build) {
            const buildStatus = run('pnpm', ['run', 'build-extension']);
            if (buildStatus !== 0) {
                return buildStatus;
            }
        }
        if (compose(['up', '-d', '--wait', service]) !== 0) {
            return 1;
        }
        // `pnpm exec`, not `npx`: npx resolves @playwright/test through a different node_modules
        // path than the specs, producing "did not expect test.describe() to be called here".
        return run('pnpm', ['exec', 'playwright', 'test', '--config', config, ...args]);
    } finally {
        compose(['down', '-v']);
    }
}

/** Ends the process with the suite's status. */
export function exitWith(status: Promise<number>): void {
    status
        .then(code => process.exit(code))
        .catch(err => {
            console.error(err);
            process.exit(1);
        });
}
