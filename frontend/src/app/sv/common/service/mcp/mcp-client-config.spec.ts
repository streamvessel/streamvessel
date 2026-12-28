import { claudeCodeCommand, codexCommand, cursorDeepLink, authorizationHeader, geminiCliCommand, mcpJsonConfig, mcpServerUrl, openCodeConfig, qwenCodeCommand, qwenCodeSignInCommand, tokenEnvExport, vsCodeDeepLink, windsurfConfig } from './mcp-client-config';

import { environment } from '../../../../../environments/environment';
import { useChosenServer } from '../../../../service/backend-url';

describe('mcp-client-config', () => {

    const TOKEN = 'svmcp_8Kj2mQxR7vL0pAe4nT';

    describe('the server address', () => {
        const HOSTED = 'https://app.streamvessel.com';
        const HOSTED_MCP = 'https://mcp.streamvessel.com';
        const PAGE = window.location.origin;
        let original: typeof environment;

        beforeEach(() => {
            original = { ...environment };
            Object.assign(environment, { backEndUrl: HOSTED, backEndPort: '', mcpUrl: HOSTED_MCP });
            useChosenServer('');
        });

        afterEach(() => {
            Object.assign(environment, original);
            useChosenServer('');
        });

        it('is the dedicated MCP host on the server it belongs to', () => {
            environment.target = 'extension';
            expect(mcpServerUrl()).toBe(HOSTED_MCP);

            environment.target = 'desktop';
            expect(mcpServerUrl()).toBe(HOSTED_MCP);

            Object.assign(environment, { target: 'web', backEndUrl: PAGE });
            expect(mcpServerUrl()).toBe(HOSTED_MCP);
        });

        it('is the page\'s own server in a web app hosted elsewhere, never the hosted service', () => {
            environment.target = 'web';

            expect(mcpServerUrl()).toBe(PAGE + '/be/mcp');
        });

        it('is the server the user chose in a packaged app', () => {
            environment.target = 'extension';
            useChosenServer('https://sv.example.com');

            expect(mcpServerUrl()).toBe('https://sv.example.com/be/mcp');
        });

        it('is the server\'s own path where the build names no MCP host', () => {
            Object.assign(environment, { target: 'extension', backEndUrl: 'http://localhost', backEndPort: '8080', mcpUrl: '' });

            expect(mcpServerUrl()).toBe('http://localhost:8080/be/mcp');
        });
    });

    it('builds the claude mcp add command with the token inlined', () => {
        const command = claudeCodeCommand(TOKEN);
        expect(command).toContain('claude mcp add --transport http streamvessel');
        expect(command).toContain(mcpServerUrl());
        expect(command).toContain(`Authorization: Bearer ${TOKEN}`);
    });

    it('uses a literal placeholder in the command when there is no token', () => {
        expect(claudeCodeCommand(null)).toContain('Bearer <YOUR_KEY>');
    });

    it('builds an .mcp.json using type http', () => {
        const config = mcpJsonConfig() as any;
        expect(config.mcpServers.streamvessel.type).toBe('http');
        expect(config.mcpServers.streamvessel.url).toBe(mcpServerUrl());
    });

    // .mcp.json gets committed, so it names the variable Claude Code expands even when a
    // token was just created: the token goes into the environment, never into the file.
    it('names the env var in .mcp.json, never the token', () => {
        const config = mcpJsonConfig() as any;
        expect(config.mcpServers.streamvessel.headers.Authorization)
            .toBe('Bearer ${STREAMVESSEL_MCP_TOKEN}');
    });

    it('round-trips the cursor deep link back to the intended config', () => {
        const link = cursorDeepLink(TOKEN);
        expect(link.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?')).toBe(true);

        const config = new URL(link).searchParams.get('config')!;
        const decoded = JSON.parse(atob(config));
        expect(decoded.url).toBe(mcpServerUrl());
        expect(decoded.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    });

    it('round-trips the vs code deep link back to the intended config', () => {
        const link = vsCodeDeepLink(TOKEN);
        expect(link.startsWith('vscode:mcp/install?')).toBe(true);

        const decoded = JSON.parse(decodeURIComponent(link.substring('vscode:mcp/install?'.length)));
        expect(decoded.name).toBe('streamvessel');
        expect(decoded.url).toBe(mcpServerUrl());
        expect(decoded.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    });

    // Codex sends the value of the variable it names; the config it writes never holds the token.
    it('adds codex with the token in an environment variable', () => {
        const command = codexCommand(TOKEN);
        expect(command).toContain(`export STREAMVESSEL_MCP_TOKEN=${TOKEN}`);
        expect(command).toContain(`codex mcp add streamvessel \\\n  --url ${mcpServerUrl()} \\\n`);
        expect(command).toContain('--bearer-token-env-var STREAMVESSEL_MCP_TOKEN');
        expect(command.split('\n').filter(line => line.includes(TOKEN)).length).toBe(1);
    });

    it('uses the placeholder in the codex export when there is no token', () => {
        expect(codexCommand(null)).toContain("export STREAMVESSEL_MCP_TOKEN='<YOUR_KEY>'");
    });

    it('adds gemini cli at user scope with the bearer header', () => {
        const command = geminiCliCommand(TOKEN);
        expect(command).toContain('gemini mcp add --scope user --transport http streamvessel');
        expect(command).toContain(mcpServerUrl());
        expect(command).toContain(`--header "Authorization: Bearer ${TOKEN}"`);
    });

    it('adds qwen code at user scope with the bearer header', () => {
        const command = qwenCodeCommand(TOKEN);
        expect(command).toContain('qwen mcp add --scope user --transport http streamvessel');
        expect(command).toContain(mcpServerUrl());
        expect(command).toContain(`--header "Authorization: Bearer ${TOKEN}"`);
    });

    it('adds qwen code for sign-in with no header', () => {
        expect(qwenCodeSignInCommand()).toBe(`qwen mcp add --scope user --transport http streamvessel ${mcpServerUrl()}`);
    });

    it('builds a windsurf config with serverUrl', () => {
        const config = windsurfConfig(TOKEN) as any;
        expect(config.mcpServers.streamvessel.serverUrl).toBe(mcpServerUrl());
        expect(config.mcpServers.streamvessel.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    });

    it('names the header for any other client', () => {
        expect(authorizationHeader(TOKEN)).toBe(`Authorization: Bearer ${TOKEN}`);
        expect(authorizationHeader(null)).toBe('Authorization: Bearer <YOUR_KEY>');
    });

    it('exports the variable .mcp.json names', () => {
        expect(tokenEnvExport(TOKEN)).toBe(`export STREAMVESSEL_MCP_TOKEN=${TOKEN}`);
    });

    // Without oauth: false OpenCode starts OAuth discovery instead of sending the header.
    it('builds an opencode remote entry that sends the header instead of signing in', () => {
        const entry = (openCodeConfig(TOKEN) as any).mcp.streamvessel;
        expect(entry.type).toBe('remote');
        expect(entry.url).toBe(mcpServerUrl());
        expect(entry.oauth).toBe(false);
        expect(entry.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    });
});
