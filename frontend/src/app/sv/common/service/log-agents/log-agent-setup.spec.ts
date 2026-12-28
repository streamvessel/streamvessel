import { environment } from '../../../../../environments/environment';
import { LogAgentSecret } from '../dto/LogAgent';
import { agentEnvVars, agentFolder, appSpecSnippet, composeSnippet, envSnippet, ingestServerUrl, isLiveSecret, LOG_AGENT_IMAGE, SECRET_FROM_ENV_CONFIG, secretFileCommand, workerSecretsSnippet, workerServerOverride } from './log-agent-setup';

describe('log agent setup', () => {

    const secret = (expiresAt: string | null): LogAgentSecret => ({ id: 's', createdAt: '2026-01-01T00:00:00Z', expiresAt, lastUsedAt: null });

    // The server writes `<prefix>/<agentId>/<instance>/YYYYMMDD/…`; "View logs" on this folder reads
    // exactly the two levels below it.
    it('puts the agent folder under its id', () => {
        expect(agentFolder({ id: 'ag1', prefix: 'agents/' })).toBe('agents/ag1/');
        expect(agentFolder({ id: 'ag1', prefix: '' })).toBe('ag1/');
        expect(agentFolder({ id: 'ag1', prefix: 'agents' })).toBe('agents/ag1/');
    });

    it('takes the folder the server reports over deriving one', () => {
        expect(agentFolder({ id: 'ag1', prefix: 'agents/', folder: 'agents/ag1/' })).toBe('agents/ag1/');
    });

    it('counts a secret with no expiry, or a future one, as live', () => {
        const now = Date.parse('2026-10-20T00:00:00Z');
        expect(isLiveSecret(secret(null), now)).toBe(true);
        expect(isLiveSecret(secret('2026-10-21T00:00:00Z'), now)).toBe(true);
        expect(isLiveSecret(secret('2026-10-19T00:00:00Z'), now)).toBe(false);
    });

    // The agent appends /be/ingest/… itself; a /be here would send it to /be/be/ingest/….
    it('points the agent at the bare origin of this backend', () => {
        expect(ingestServerUrl()).not.toMatch(/\/be$/);
        expect(ingestServerUrl()).not.toMatch(/\/$/);
        expect(() => new URL(ingestServerUrl())).not.toThrow();
    });

    // The variables every way of running the agent sets; the Compose and App Platform snippets
    // are two instances of them.
    it('names the variables the agent reads, with the secret as a file', () => {
        expect(agentEnvVars('sva_1').map(variable => variable.name))
            .toEqual(['SV_SERVER', 'SV_CLIENT_ID', 'SV_CLIENT_SECRET_FILE', 'SV_CLIENT_SECRET', 'SV_INSTANCE', 'SV_STORAGE_DIR']);
        const env = envSnippet('sva_1');
        expect(env).toContain(`SV_SERVER=${ingestServerUrl()}`);
        expect(env).toContain('SV_CLIENT_ID=sva_1');
        expect(env).toContain('SV_CLIENT_SECRET_FILE=/etc/sv-log-agent/secret');
        expect(env).not.toContain('svas_');
        // Listed as the other way, but the block to copy carries only the recommended one.
        expect(env).not.toMatch(/^SV_CLIENT_SECRET=/m);
    });

    it('labels the file as recommended and the variable as its alternative', () => {
        const labels = Object.fromEntries(agentEnvVars('sva_1').map(variable => [variable.name, variable.label]));
        expect(labels['SV_CLIENT_SECRET_FILE']).toBe('recommended');
        expect(labels['SV_CLIENT_SECRET']).toBe('alternative');
    });

    // Never bake the secret into an image or the compose file: it is a mounted file.
    it('mounts the secret as a file in Compose, and keeps its value out of the file', () => {
        const compose = composeSnippet('sva_1');
        expect(compose).toContain(`image: ${LOG_AGENT_IMAGE}:latest`);
        expect(compose).toContain('SV_CLIENT_ID: sva_1');
        expect(compose).toContain('SV_CLIENT_SECRET_FILE: /run/secrets/sv_client_secret');
        expect(compose).toContain('file: ./sv_client_secret');
        expect(compose).not.toContain('svas_');
        expect(compose).not.toMatch(/SV_CLIENT_SECRET:/);
        // The image's own config: nginx's access log in, state on a volume at its default path.
        expect(compose).toContain('/var/log/nginx:/var/log/nginx:ro');
        expect(compose).toContain('sv-state:/var/lib/sv-log-agent');
    });

    it('writes the secret file readable by its owner only', () => {
        expect(secretFileCommand('svas_abc')).toBe(`umask 077 && printf '%s' 'svas_abc' > sv_client_secret`);
    });

    // App Platform forwards to collector's Cloudflare Worker, which holds the agent's credentials;
    // the app spec carries only the Worker's own password, by reference.
    it('points App Platform at the Worker, with no agent secret in the spec', () => {
        const spec = appSpecSnippet();
        expect(spec).toContain('open_search:');
        expect(spec).toContain('workers.dev');
        expect(spec).toContain('user: streamvessel');
        expect(spec).toContain('password: ${BULK_PASSWORD}');
        expect(spec).not.toContain('svas_');
        expect(spec).not.toContain('sv-log-agent');
    });

    // `wrangler secret put` prompts for the value; on the command line `ps` and the history keep it.
    it('has the Worker read its secrets at the prompt', () => {
        const commands = workerSecretsSnippet();
        for (const name of ['SV_CLIENT_ID', 'SV_CLIENT_SECRET', 'BULK_PASSWORD']) {
            expect(commands).toContain(`npx wrangler secret put ${name} `);
        }
        expect(commands).not.toContain('svas_abc');
        expect(commands).not.toContain('|');
    });

    it('tells the Worker about a server only when it is not the default one', () => {
        const original = environment.backEndUrl;
        try {
            environment.backEndUrl = window.location.origin;
            expect(workerServerOverride()).toBeNull();

            environment.backEndUrl = 'https://app.streamvessel.com';
            expect(workerServerOverride()).toBe(window.location.origin);
        }
        finally {
            environment.backEndUrl = original;
        }
    });

    // collector's README: where no file can be mounted, the config reads the variable instead.
    it('offers the env-variable form of the secret as a config change', () => {
        expect(SECRET_FROM_ENV_CONFIG).toContain('client_secret: ${env:SV_CLIENT_SECRET}');
        expect(SECRET_FROM_ENV_CONFIG).not.toContain('client_secret_file');
    });
});
