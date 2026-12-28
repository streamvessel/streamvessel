import { claudeCodeCommand, codexCommand, cursorDeepLink, authorizationHeader, geminiCliCommand, mcpJsonConfig, mcpServerUrl, openCodeConfig, qwenCodeCommand, qwenCodeSignInCommand, tokenEnvExport, vsCodeDeepLink, windsurfConfig } from './mcp-client-config';

import { environment } from '../../../../../environments/environment';

describe('mcp-client-config', () => {

    const TOKEN = 'svmcp_8Kj2mQxR7vL0pAe4nT';

    it('is the configured backend address, not the page the config came from', () => {
        const originalTarget = environment.target;
        const originalUrl = environment.backEndUrl;
        const originalPort = environment.backEndPort;
        const originalMcpUrl = environment.mcpUrl;
        environment.backEndUrl = 'https://app.streamvessel.com';
        environment.backEndPort = '';
        environment.mcpUrl = '';
        try {
            const web = (environment.target = 'web', mcpServerUrl());
            const extension = (environment.target = 'extension', mcpServerUrl());
            const desktop = (environment.target = 'desktop', mcpServerUrl());

            expect(web).toBe('https://app.streamvessel.com/be/mcp');
            expect([extension, desktop]).toEqual([web, web]);
        }
        finally {
            environment.target = originalTarget;
            environment.backEndUrl = originalUrl;
            environment.backEndPort = originalPort;
            environment.mcpUrl = originalMcpUrl;
        }
    });

    it('hands out the dedicated MCP host where one is configured', () => {
        const originalMcpUrl = environment.mcpUrl;
        environment.mcpUrl = 'https://mcp.streamvessel.com';
        try {
            expect(mcpServerUrl()).toBe('https://mcp.streamvessel.com');
        }
        finally {
            environment.mcpUrl = originalMcpUrl;
        }
    });

    it('carries a configured port into the URL it hands out', () => {
        const originalUrl = environment.backEndUrl;
        const originalPort = environment.backEndPort;
        const originalMcpUrl = environment.mcpUrl;
        environment.backEndUrl = 'http://localhost';
        environment.backEndPort = '8080';
        environment.mcpUrl = '';
        try {
            expect(mcpServerUrl()).toBe('http://localhost:8080/be/mcp');
        }
        finally {
            environment.backEndUrl = originalUrl;
            environment.backEndPort = originalPort;
            environment.mcpUrl = originalMcpUrl;
        }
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
