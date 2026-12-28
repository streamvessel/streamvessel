import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { CHECKOUT_ROOT, COMPOSE_PROJECT, MINISTACK_PORT, WEBDAV_PORT } from './env';

const COMPOSE_FILE = path.join(__dirname, 'docker-compose.yml');

// No shell: true — a shell would re-split args, breaking checkout paths containing a space.
export function compose(args: string[]): number {
    const result = spawnSync(
        'docker',
        ['compose', '-f', COMPOSE_FILE, '-p', COMPOSE_PROJECT, ...args],
        {
            stdio: 'inherit',
            cwd: CHECKOUT_ROOT,
            env: {
                ...process.env,
                MINISTACK_PORT: String(MINISTACK_PORT),
                WEBDAV_PORT: String(WEBDAV_PORT),
            },
        },
    );
    if (result.error) {
        console.error(`Failed to run docker: ${result.error.message}. Is the docker CLI installed and on PATH?`);
    }
    return result.status ?? 1;
}

if (require.main === module) {
    process.exit(compose(process.argv.slice(2)));
}
