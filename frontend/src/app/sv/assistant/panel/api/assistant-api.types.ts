import { Message } from '@ag-ui/core';

/** `backend/docs/openapi/assistant.json`, and the versioning routes in `backend/docs/openapi/connections.json`. */

export type AiServiceKind = 'ANTHROPIC' | 'OPENAI' | 'OPENAI_COMPATIBLE';

/** One of the user's AI services. The key is write-only and never answered. */
export interface AiService {
    id: string;
    kind: AiServiceKind;
    name: string;
    /** Set only for OPENAI_COMPATIBLE. */
    baseUrl: string | null;
    model: string;
    isDefault: boolean;
    createdAt: string;
    /**
     * The key's last four characters, for a key long enough to show them; null for a short key, and
     * absent or null for a service saved before the server kept it. Never the key.
     */
    keyHint?: string | null;
    /** When the key was last saved; absent or null for a service saved before the server kept it. */
    keySavedAt?: string | null;
}

export interface AiServiceRequest {
    kind: AiServiceKind;
    name: string;
    baseUrl?: string | null;
    model: string;
    /** Required on create; absent on update keeps the stored key. */
    apiKey?: string;
    isDefault?: boolean;
}

/** The test message was answered with a tool call. */
export interface AiServiceTestResult {
    toolsSupported: true;
    model?: string;
}

/**
 * POST /ai-services/models: a key typed in the form, or the stored key of `serviceId`, which the server
 * uses only while `kind` and `baseUrl` still match that service.
 */
export interface ModelListRequest {
    kind: AiServiceKind;
    baseUrl?: string | null;
    apiKey?: string;
    serviceId?: string | null;
}

/** `AI_SERVICE`: the AI service's own list. A deployment that chooses its models may add more. */
export type ModelListSource = 'AI_SERVICE' | (string & {});

/** `description` and `recommended` are set only by a list the deployment chooses itself. */
export interface ListedModel {
    id: string;
    displayName?: string | null;
    createdAt?: string | null;
    description?: string | null;
    recommended?: boolean | null;
}

export interface ModelList {
    models: ListedModel[];
    source: ModelListSource;
}

/** What the AI service said, in the shape storage errors use for `provider`. */
export interface AiServiceAnswer {
    status: number;
    message: string;
}

export type AssistantErrorCode =
    | 'AssistantBusy' | 'AiServiceRequired' | 'SecretKeyUnreadable' | 'AiServiceRejectedKey'
    | 'AiServiceRateLimited' | 'AiServiceUnavailable' | 'AiServiceRefused' | 'ContextTooLong'
    | 'ToolsUnsupported' | 'ModelListUnavailable' | 'ThreadExpired' | 'RunLimitReached' | 'AssistantFailed' | 'AssistantSuperseded'
    | 'RunNotActive' | 'InvalidQueuedMessage' | 'VersioningRequestNotOffered' | 'TooManyVersioningRequests' | 'ConsentNotOffered';

/** GET /threads/{threadId}: what the stream showed, with the server's message ids. */
export interface AssistantThread {
    threadId: string;
    running: boolean;
    /** The last run ended before it finished (the tab left, an error): the last question may have no answer. */
    interrupted: boolean;
    /** Empty for a thread the server keeps nothing of (never used, expired). */
    messages: Message[];
}

/** An HTTP error's body from `/api/assistant/**`. */
export interface AssistantErrorBody {
    httpStatus: number;
    message: string;
    errorCode?: AssistantErrorCode;
    aiService?: AiServiceAnswer | null;
}

/** "Don't ask again for this bucket". */
export interface Consent {
    id: string;
    connectionId: string;
    bucket: string;
    createdAt: string;
}

export type Versioning = 'ON' | 'SUSPENDED' | 'NEVER_ON' | 'NOT_SUPPORTED';

/** What a confirm card says of the bucket's versioning: `UNKNOWN` when the server could not read it. Only the card has it. */
export type CardVersioning = Versioning | 'UNKNOWN';

/** SUSPENDED and NEVER_ON both show as off. */
export function versioningOn(versioning: CardVersioning | null | undefined): boolean {
    return versioning === 'ON';
}

export type OldVersionExpiry = 'EXPIRES' | 'KEPT_UNTIL_DELETED' | 'NOT_SUPPORTED' | 'FAILED' | 'UNCHANGED';

export interface BucketVersioningChange {
    status: Versioning;
    oldVersionExpiry?: OldVersionExpiry;
    expireOldVersionsAfterDays?: number;
    provider?: { status?: number; message?: string } | null;
}

/** What the explorer shows, sent with every run (`forwardedProps.explorer`). */
export interface ExplorerView {
    connectionId: string;
    bucket: string;
    /** The folder on screen, ending in '/', or empty for the bucket root. Absolute. */
    prefix: string;
    /** At most 100, absolute. */
    selectedKeys: string[];
}

export interface AssistantForwardedProps {
    /** Absent uses the default AI service. */
    aiServiceId?: string | null;
    explorer: ExplorerView;
}
