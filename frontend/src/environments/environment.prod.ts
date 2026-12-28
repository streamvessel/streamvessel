export const environment = {
  production: true,
    backEndPrefix: '/be',
    legal: {
        termsUrl: 'https://streamvessel.com/tos',
        privacyUrl: 'https://streamvessel.com/privacy'
    },
    target: 'web',
    backEndUrl: 'https://app.streamvessel.com',
    backEndPort: '',
    mcpUrl: 'https://mcp.streamvessel.com',
    // google, github and ga4 hold no real values here: scripts/fill-build-values.mjs writes them
    // into the finished build.
    google: {
        driveClientId: '',
    },
    github: {
        clientId: '',
        appSlug: '',
    },
    ga4: {
        measurementId: 'G-XXXXXXXXX',
        apiSecret: '',
        enabled: false,
        // Must stay non-empty: ng-ga4 falls back to window.location.href for
        // page_location, which no in-app redaction can reach.
        siteUrl: 'https://app.streamvessel.com'
    },
    features: {
        GOOGLE_DRIVE: 'on',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'on',
        WEBDAV: 'coming-soon',
        AZURE_BLOB: 'coming-soon',
        LOCAL_DISK: 'off',
        CONNECTION_ISSUE_REPORT: 'off',
        CONNECTION_SHARING: 'on',
        PUBLIC_LINKS: 'on',
        AUTOMATIONS: 'off',
        RECEIVE_SHARED_CONNECTIONS: 'on',
        DISABLE_LOGIN: 'off',
        // The MCP page, its token dialogs and an AI app's consent screen; the server's `mcp` switch also decides.
        MCP: 'on',
        MAINTENANCE: 'on',
        // Log agents: off until the backend ingest routes ship; ?features=LOG_AGENTS shows them.
        LOG_AGENTS: 'off',
        // Off until the server's agent route ships; ?features=ASSISTANT shows it. The server's switch also decides.
        ASSISTANT: 'off',
        PANE_FUNCTION_KEYS: 'off',
        SCOPED_CLOUD_CONNECTIONS_ENABLED: 'on',
    }
};
