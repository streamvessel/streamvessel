/** Mirrors the server's `ingest/dto`: the `/api/ingest/agents` routes. */

/** One client secret. Carries no value: the value is in a creation response and nowhere else. */
export interface LogAgentSecret {
    id: string;
    createdAt: string;
    /** Null for no expiry, which is the default. */
    expiresAt: string | null;
    lastUsedAt: string | null;
}

/** A host or container that has uploaded, by the name it reports. For display only: the name is
 *  not authenticated. */
export interface LogAgentInstance {
    name: string;
    firstSeenAt: string;
    lastSeenAt: string;
}

export interface LogAgent {
    id: string;
    /** `sva_…`. Public: every container running the agent shares it. */
    clientId: string;
    name: string;
    connectionId: string;
    bucket: string;
    /** Bucket-absolute, empty or ending in '/', as the server normalised it. */
    prefix: string;
    /** `<prefix><id>/` inside `bucket`: where the agent writes, and where "View logs" opens. */
    folder: string;
    createdAt: string;
    revokedAt: string | null;
    secrets: LogAgentSecret[];
    instances: LogAgentInstance[];
}

export interface CreateLogAgentRequest {
    name: string;
    connectionId: string;
    bucket: string;
    /** Omitted for the bucket's root. */
    prefix?: string;
}

/** The only response that carries the first secret. Its row is `agent.secrets[0]`. */
export interface CreatedLogAgent {
    agent: LogAgent;
    clientId: string;
    /** `svas_…`. */
    clientSecret: string;
}

/** The only response that carries this secret. */
export interface CreatedLogAgentSecret {
    secret: LogAgentSecret;
    clientSecret: string;
}
