// Environment configuration for the Electron desktop build (development).
// See environment.electron.ts for what the desktop target turns on.

export const environment = {
    production: false,
    target: 'desktop',
    backEndUrl: 'https://app.streamvessel.com',
    backEndPort: '',
    mcpUrl: 'https://mcp.streamvessel.com',
    backEndPrefix: '/be',
    legal: {
        termsUrl: 'https://streamvessel.com/tos',
        privacyUrl: 'https://streamvessel.com/privacy'
    },
    google: {
        driveClientId: '',
    },
    github: {
        clientId: '',
        appSlug: '',
    },
    ga4: {
        measurementId: '',
        apiSecret: '',
        enabled: false,
        siteUrl: 'https://desktop.streamvessel.com'
    },
    features: {
        DISABLE_CSRF: 'on',
        DISABLE_LOGIN: 'off',
        GOOGLE_DRIVE: 'off',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'coming-soon',
        WEBDAV: 'on',
        AZURE_BLOB: 'on',
        LOCAL_DISK: 'on',
        CONNECTION_ISSUE_REPORT: 'off',
        CONNECTION_SHARING: 'on',
        PUBLIC_LINKS: 'on',
        AUTOMATIONS: 'off',
        RECEIVE_SHARED_CONNECTIONS: 'on',
        // The MCP page, its token dialogs and an AI app's consent screen; the server's `mcp` switch also decides.
        MCP: 'on',
        MAINTENANCE: 'on',
        // Log agents: off until the backend ingest routes ship; ?features=LOG_AGENTS shows them.
        LOG_AGENTS: 'off',
        // Off until the server's agent route ships; ?features=ASSISTANT shows it, signed in. The server's switch also decides.
        ASSISTANT: 'off',
        PANE_FUNCTION_KEYS: 'on',
        SCOPED_CLOUD_CONNECTIONS_ENABLED: 'on',
    }
};
