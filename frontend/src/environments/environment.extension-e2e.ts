// E2e overrides for the extension build. NOT a build configuration: the suite
// builds `extension` and e2e/setup/extension.setup.ts patches this object into
// its copies under dist/extension-e2e*, so the tests run the artifact that ships.
//
// Mirrors environment.extension.ts except for three things:
//
// The GA4 credentials are placeholders. The suite intercepts
// www.google-analytics.com and DNS-blocks it, and asserts on event names and
// params only (e2e/cloud/ga4/capture.ts), so the real values buy nothing here. An
// invalid api_secret means a hit that somehow escaped both guards is rejected
// by GA4 rather than written to the live property.
//
// The `google` block is absent: no live OAuth client id belongs in a throwaway
// test artifact. The Drive entries are hidden by the missing google block alone, which
// e2e/setup/prepare-extension-dirs.test.ts guards.
//
// The `github` block IS carried, with a placeholder id: the suite covers the device
// flow against a stub, and githubEnabled() reads the client id, so its absence would
// hide the very surfaces being tested. The GITHUB flag ships coming soon; specs turn
// it on per navigation.
//
// Keep every other field in lockstep with environment.extension.ts.

export const environment = {
    production: true,
    target: 'extension',
    // The CSRF interceptor is gated off by DISABLE_CSRF; sign-in is live, and the suite's
    // mock backend answers it.
    backEndUrl: 'https://app.streamvessel.com',
    backEndPort: '',
    mcpUrl: 'https://mcp.streamvessel.com',
    backEndPrefix: '/be',
    legal: {
        termsUrl: 'https://streamvessel.com/tos',
        privacyUrl: 'https://streamvessel.com/privacy'
    },
    github: {
        clientId: 'e2e-client-id',
        appSlug: 'e2e-stream-vessel',
    },
    ga4: {
        measurementId: 'G-E2ETESTONLY',
        apiSecret: 'e2e-placeholder-not-a-real-secret',
        enabled: true,
        siteUrl: 'https://extension.streamvessel.com'
    },
    features: {
        DISABLE_CSRF: 'on',
        DISABLE_LOGIN: 'off',
        GOOGLE_DRIVE: 'on',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'on',
        WEBDAV: 'on',
        AZURE_BLOB: 'coming-soon',
        LOCAL_DISK: 'off',
        CONNECTION_ISSUE_REPORT: 'on',
        CONNECTION_SHARING: 'on',
        PUBLIC_LINKS: 'on',
        AUTOMATIONS: 'off',
        RECEIVE_SHARED_CONNECTIONS: 'on',
        // The MCP page, its token dialogs and an AI app's consent screen; the server's `mcp` switch also decides.
        MCP: 'on',
        MAINTENANCE: 'on',
        // Log agents: off until the backend ingest routes ship; ?features=LOG_AGENTS shows them.
        LOG_AGENTS: 'off',
        // The assistant is web only: the device's connections are out of the server's reach.
        ASSISTANT: 'off',
        PANE_FUNCTION_KEYS: 'off',
        SCOPED_CLOUD_CONNECTIONS_ENABLED: 'on',
    }
};
