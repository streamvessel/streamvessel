// This file can be replaced during build by using the `fileReplacements` array.
// `ng build` replaces `environment.ts` with `environment.prod.ts`.
// The list of file replacements can be found in `angular.json`.

export const environment = {
    production: false,
    target: 'web',
    backEndUrl: 'http://localhost',
    backEndPort: '',
    mcpUrl: '',
    backEndPrefix: '/be',
    // Where the terms of service and privacy policy live. An empty value hides every link to
    // that page; the routes that redirect to it then fall through to the 404.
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
        siteUrl: ''
    },
    // Flags, their meaning and both ways to flip one: docs/feature-flags.md
    features: {
        GOOGLE_DRIVE: 'on',
        GITHUB: 'coming-soon',
        ZOOM: 'coming-soon',
        WEBEX: 'on',
        WEBDAV: 'coming-soon',
        AZURE_BLOB: 'on',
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

/*
 * For easier debugging in development mode, you can import the following file
 * to ignore zone related error stack frames such as `zone.run`, `zoneDelegate.invokeTask`.
 *
 * This import should be commented out in production mode because it will have a negative impact
 * on performance if an error is thrown.
 */
// import 'zone.js/plugins/zone-error';  // Included with Angular CLI.
