import { defaultBackendOrigin, publicServerOrigin } from '../../../../service/backend-url';
import { LogAgent, LogAgentSecret } from '../dto/LogAgent';

/** The agent's public image, built from streamvessel/collector. */
export const LOG_AGENT_IMAGE = 'ghcr.io/streamvessel/sv-log-agent';

/** The server refuses a third live secret, which is what makes rotation a two-step move. */
export const MAX_LIVE_SECRETS = 2;

/** The file Compose mounts the secret from. Never the image, never the compose file. */
const SECRET_FILE = 'sv_client_secret';

/** What the agent is pointed at: the origin alone, no trailing slash. The agent adds
 *  `/be/ingest/oauth/token` and `/be/ingest/uploads` itself (streamvessel/collector's README). */
export function ingestServerUrl(): string {
    return publicServerOrigin();
}

/** Where the image's own config keeps read offsets and the persistent queue. */
const STATE_DIR = '/var/lib/sv-log-agent';

/** Where the agent's files land: under its id, not its editable name, so a rename moves nothing.
 *  The server reports it; derived the same way only if it did not. */
export function agentFolder(agent: Pick<LogAgent, 'id' | 'prefix'> & { folder?: string }): string {
    if (agent.folder) return agent.folder;
    const prefix = agent.prefix ?? '';
    return `${prefix && !prefix.endsWith('/') ? prefix + '/' : prefix}${agent.id}/`;
}

export function isLiveSecret(secret: LogAgentSecret, now = Date.now()): boolean {
    return !secret.expiresAt || Date.parse(secret.expiresAt) > now;
}

export function liveSecretCount(agent: LogAgent, now = Date.now()): number {
    return agent.secrets.filter(secret => isLiveSecret(secret, now)).length;
}

export interface AgentEnvVar {
    name: string;
    /** What to set it to; for the secret, a path to a file that holds it. */
    value: string;
    purpose: string;
    /** The two ways to supply the secret, shown side by side: one is the one to pick. */
    label?: 'recommended' | 'alternative';
    /** Listed but left out of the copyable block, which shows the recommended form. */
    alternative?: boolean;
}

/**
 * What the agent reads from its environment, whatever runs it (streamvessel/collector's README,
 * "Configuration"). The secret is best a file, which the agent re-reads, so rotating is a file swap
 * with no restart; SV_CLIENT_SECRET with SECRET_FROM_ENV_CONFIG is the fallback where no file can
 * be mounted.
 */
export function agentEnvVars(clientId: string): AgentEnvVar[] {
    return [
        { name: 'SV_SERVER', value: ingestServerUrl(), purpose: 'The StreamVessel server the agent gets its tokens and upload links from.' },
        { name: 'SV_CLIENT_ID', value: clientId, purpose: 'This agent\'s client id. Not secret: every host running the agent shares it.' },
        { name: 'SV_CLIENT_SECRET_FILE', value: '/etc/sv-log-agent/secret', label: 'recommended', purpose: 'Path to a file holding the client secret, readable only by the agent. The agent re-reads it, so rotating needs no restart.' },
        { name: 'SV_CLIENT_SECRET', value: '<client secret>', label: 'alternative', alternative: true, purpose: 'The client secret itself, for platforms that cannot mount a file. Set it as an encrypted variable, and use one or the other. Rotating then needs a restart.' },
        { name: 'SV_INSTANCE', value: 'my-host', purpose: 'Optional. Names this host\'s folder (letters, digits, dot, dash, underscore); the host name by default. Keep it stable across deploys.' },
        { name: 'SV_STORAGE_DIR', value: STATE_DIR, purpose: 'Optional. Where read offsets and the upload queue are kept; keep it on a volume so a restart neither re-sends nor drops lines.' },
    ];
}

/** The variables as shell assignments, ahead of the agent's own command. */
export function envSnippet(clientId: string): string {
    return agentEnvVars(clientId).filter(variable => !variable.alternative)
        .map(variable => `${variable.name}=${variable.value}`).join('\n');
}

/** Writes the secret where the Compose file mounts it from, readable by its owner only.
 *  Single-quoted: an `svas_` value holds no quote, and nothing in it is expanded. */
export function secretFileCommand(secret: string): string {
    return `umask 077 && printf '%s' '${secret}' > ${SECRET_FILE}`;
}

/** The secret is a Compose secret read through SV_CLIENT_SECRET_FILE, which the agent re-reads,
 *  so a rotation is a file swap with no rebuild. */
export function composeSnippet(clientId: string): string {
    return [
        'services:',
        '  sv-log-agent:',
        `    image: ${LOG_AGENT_IMAGE}:latest`,
        '    restart: unless-stopped',
        '    user: "0"   # read logs written by another container\'s user',
        '    environment:',
        `      SV_SERVER: ${ingestServerUrl()}`,
        `      SV_CLIENT_ID: ${clientId}`,
        `      SV_CLIENT_SECRET_FILE: /run/secrets/${SECRET_FILE}`,
        '      # One folder per host: letters, digits, dot, dash and underscore.',
        '      SV_INSTANCE: my-host',
        '    secrets:',
        `      - ${SECRET_FILE}`,
        '    volumes:',
        '      # The logs to ship: the image\'s own config tails /var/log/nginx/access.log.',
        '      - /var/log/nginx:/var/log/nginx:ro',
        '      # Read offsets and the upload queue, so a restart neither re-sends nor drops lines.',
        `      - sv-state:${STATE_DIR}`,
        '',
        'secrets:',
        `  ${SECRET_FILE}:`,
        `    file: ./${SECRET_FILE}`,
        '',
        'volumes:',
        '  sv-state:',
    ].join('\n');
}

/** The agent's config change that reads the secret from SV_CLIENT_SECRET instead of a file:
 *  for platforms with no file mounts. Rotating then needs a restart (collector's README,
 *  "Supplying the secret"). */
export const SECRET_FROM_ENV_CONFIG = [
    'extensions:',
    '  oauth2client:',
    '    client_secret: ${env:SV_CLIENT_SECRET}',
].join('\n');

/** collector's Cloudflare Worker: App Platform forwards to it, so App Platform runs nothing extra. */
export const WORKER_DEPLOY_URL =
    'https://deploy.workers.cloudflare.com/?url=https://github.com/streamvessel/collector/tree/main/cloudflare-worker';

/** The Worker's three secrets, as `wrangler secret put` reads them: pasted at the prompt, never
 *  on the command line, where `ps` and the shell history would keep them. */
export function workerSecretsSnippet(): string {
    return [
        'npx wrangler secret put SV_CLIENT_ID       # paste the client id (sva_…)',
        'npx wrangler secret put SV_CLIENT_SECRET   # paste the client secret (svas_…)',
        'npx wrangler secret put BULK_PASSWORD      # a new password: openssl rand -base64 32',
        'npx wrangler deploy',
    ].join('\n');
}

/** The Worker's own `SV_SERVER` is app.streamvessel.com; another server is set in its wrangler.toml. */
export function workerServerOverride(): string | null {
    return ingestServerUrl() === defaultBackendOrigin() ? null : ingestServerUrl();
}

/**
 * App Platform's log forwarding pointed at the Worker, as an OpenSearch destination, on each
 * component whose logs are wanted. No secret of the agent's: the Worker holds those.
 */
export function appSpecSnippet(): string {
    return [
        'services:',
        '  - name: web   # each component whose logs you want',
        '    log_destinations:',
        '      - name: streamvessel',
        '        open_search:',
        '          endpoint: https://streamvessel-log-worker.<your-account>.workers.dev',
        '          basic_auth:',
        '            user: streamvessel',
        '            password: ${BULK_PASSWORD}   # store as an encrypted app env var',
        '          index_name: logs',
    ].join('\n');
}
