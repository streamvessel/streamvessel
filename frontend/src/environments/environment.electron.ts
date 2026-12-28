// Environment configuration for the Electron desktop build (production).
//
// The desktop app is the extension wrapped in Electron, so it takes the same
// local-only renderer paths: hash routing for file:// loading, no backend OAuth
// wiring, no registration or login guards, connections-first landing route,
// simpler menu, engagement self-hidden (no Web Store id off the extension), CSRF and
// backend auth disabled.

export const environment = {
    production: true,
    target: 'desktop',
    backEndUrl: 'https://app.streamvessel.com',
    backEndPort: '',
    mcpUrl: 'https://mcp.streamvessel.com',
    backEndPrefix: '/be',
    legal: {
        termsUrl: 'https://streamvessel.com/tos',
        privacyUrl: 'https://streamvessel.com/privacy'
    },
    // Empty: Google Drive is off on desktop, and GitHub is coming soon.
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
        DISABLE_LOGIN: 'on',
        GOOGLE_DRIVE: 'off',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'coming-soon',
        WEBDAV: 'on',
        AZURE_BLOB: 'coming-soon',
        LOCAL_DISK: 'off',
        CONNECTION_ISSUE_REPORT: 'off',
        CONNECTION_SHARING: 'off',
        PUBLIC_LINKS: 'off',
        AUTOMATIONS: 'off',
        RECEIVE_SHARED_CONNECTIONS: 'off',
        // The MCP page, its token dialogs and an AI app's consent screen; the server's `mcp` switch also decides.
        MCP: 'on',
        MAINTENANCE: 'on',
        // Log agents: off until the backend ingest routes ship; ?features=LOG_AGENTS shows them.
        LOG_AGENTS: 'off',
        // The assistant is web only: the device's connections are out of the server's reach.
        ASSISTANT: 'off',
        PANE_FUNCTION_KEYS: 'on',
        SCOPED_CLOUD_CONNECTIONS_ENABLED: 'off',
    }
};
