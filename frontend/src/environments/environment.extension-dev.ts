// Environment configuration for Chrome extension development build

export const environment = {
    production: false,
    target: 'extension',
    backEndUrl: 'http://localhost',
    backEndPort: '8080',
    mcpUrl: '',
    backEndPrefix: '/be',
    legal: {
        termsUrl: 'https://streamvessel.com/tos',
        privacyUrl: 'https://streamvessel.com/privacy'
    },
    // Empty hides the Google Drive actions and keeps GitHub coming soon. To use them, put in ids of your own.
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
        siteUrl: 'https://extension-dev.streamvessel.com'
    },
    features: {
        DISABLE_CSRF: 'on',
        DISABLE_LOGIN: 'off',
        GOOGLE_DRIVE: 'on',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'on',
        WEBDAV: 'on',
        AZURE_BLOB: 'on',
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
