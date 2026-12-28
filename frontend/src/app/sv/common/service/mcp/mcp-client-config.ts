import { environment } from '../../../../../environments/environment';
import { defaultBackendOrigin, publicServerOrigin } from '../../../../service/backend-url';

const MCP_SERVER_NAME = 'streamvessel';
export const TOKEN_PLACEHOLDER = '<YOUR_KEY>';
const TOKEN_ENV_VAR = 'STREAMVESSEL_MCP_TOKEN';

/**
 * The server's own /be/mcp, or its dedicated MCP host. `mcpUrl` belongs to the build's server
 * alone: on any other, it would send that server's token to the wrong place.
 */
export function mcpServerUrl(): string {
    const origin = publicServerOrigin();
    return environment.mcpUrl && origin === defaultBackendOrigin()
        ? environment.mcpUrl
        : origin + environment.backEndPrefix + '/mcp';
}

function authHeader(token: string | null): string {
    return `Bearer ${token ?? TOKEN_PLACEHOLDER}`;
}

function serverEntry(token: string | null): object {
    return { type: 'http', url: mcpServerUrl(), headers: { Authorization: authHeader(token) } };
}

export function claudeCodeCommand(token: string | null): string {
    return `claude mcp add --transport http ${MCP_SERVER_NAME} \\\n`
        + `  ${mcpServerUrl()} \\\n`
        + `  --header "Authorization: ${authHeader(token)}"`;
}

/** Codex reads a bearer token from an environment variable it names, never from its config file. */
export function codexCommand(token: string | null): string {
    return `${tokenEnvExport(token)}\n`
        + `codex mcp add ${MCP_SERVER_NAME} \\\n`
        + `  --url ${mcpServerUrl()} \\\n`
        + `  --bearer-token-env-var ${TOKEN_ENV_VAR}`;
}

/** User scope, so the token lands in ~/.gemini/settings.json rather than a project file that gets committed. */
export function geminiCliCommand(token: string | null): string {
    return `gemini mcp add --scope user --transport http ${MCP_SERVER_NAME} \\\n`
        + `  ${mcpServerUrl()} \\\n`
        + `  --header "Authorization: ${authHeader(token)}"`;
}

/** No header: Qwen Code meets the 401, finds the OAuth server and signs in when the user picks Authenticate in /mcp. */
export function qwenCodeSignInCommand(): string {
    return `qwen mcp add --scope user --transport http ${MCP_SERVER_NAME} ${mcpServerUrl()}`;
}

/** User scope, so the token lands in ~/.qwen/settings.json rather than a project file that gets committed. */
export function qwenCodeCommand(token: string | null): string {
    return `qwen mcp add --scope user --transport http ${MCP_SERVER_NAME} ${mcpServerUrl()} \\\n`
        + `  --header "Authorization: ${authHeader(token)}"`;
}

/** Windsurf's ~/.codeium/windsurf/mcp_config.json names a remote server's address `serverUrl`. */
export function windsurfConfig(token: string | null): object {
    return {
        mcpServers: {
            [MCP_SERVER_NAME]: { serverUrl: mcpServerUrl(), headers: { Authorization: authHeader(token) } }
        }
    };
}

/** OpenCode tries OAuth on every remote server unless told not to, so a header-only entry sets `oauth: false`. */
export function openCodeConfig(token: string | null): object {
    return {
        $schema: 'https://opencode.ai/config.json',
        mcp: {
            [MCP_SERVER_NAME]: {
                type: 'remote', url: mcpServerUrl(), enabled: true, oauth: false,
                headers: { Authorization: authHeader(token) }
            }
        }
    };
}

/** The header any remote MCP client asks for beside the URL, for apps without a snippet of their own. */
export function authorizationHeader(token: string | null): string {
    return `Authorization: ${authHeader(token)}`;
}

/**
 * Sets the variable `.mcp.json` names, which is what keeps the token out of the committed file.
 * The placeholder is quoted: bare, its `<` and `>` are redirections and the line will not run.
 */
export function tokenEnvExport(token: string | null): string {
    return `export ${TOKEN_ENV_VAR}=${token ?? `'${TOKEN_PLACEHOLDER}'`}`;
}

/** Always the variable, never the token: the file is meant to be committed with the project. */
export function mcpJsonConfig(): object {
    return { mcpServers: { [MCP_SERVER_NAME]: serverEntry('${' + TOKEN_ENV_VAR + '}') } };
}

export function cursorDeepLink(token: string | null): string {
    const config = btoa(JSON.stringify(serverEntry(token)));
    return `cursor://anysphere.cursor-deeplink/mcp/install`
        + `?name=${MCP_SERVER_NAME}&config=${encodeURIComponent(config)}`;
}

export function vsCodeDeepLink(token: string | null): string {
    const payload = { name: MCP_SERVER_NAME, ...serverEntry(token) };
    return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(payload))}`;
}
