/** The answer of GET /be/api/install/config from a server that serves everything. */
export const ALL_ON = {
    dedicated: false, branding: null,
    signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
    features: {
        sharing: true, publicLinks: true, mcp: true, logIngest: false, automations: false,
        zoom: { personal: true, company: false }, webex: { personal: true, company: true },
        connectionReports: false, maintenance: true,
    },
};

/** The same from one that offers the assistant. */
export const SERVING_ASSISTANT = { ...ALL_ON, features: { assistant: true, sharing: true } };
