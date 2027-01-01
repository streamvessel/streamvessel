import { backendErrorCode } from '../../../service/backend-error-code';
import { plural } from '../../storage-manager/common/plural';
import { AiServiceAnswer, AssistantErrorBody, AssistantErrorCode } from './api/assistant-api.types';

/** What a first run needs, in words someone who has never used an API key can act on. */
export const FIRST_RUN = 'Connect an AI account you pay for (OpenAI, Anthropic or another). You\'ll need an API key from it.';

export type ErrorRemedy = 'retry' | 'new-conversation' | 'ai-services' | 'continue' | 'sign-in' | 'none';

export interface AssistantFailure {
    code: AssistantErrorCode | 'Unavailable' | 'Off' | 'Unknown';
    message: string;
    remedy: ErrorRemedy;
    aiService?: AiServiceAnswer | null;
    /** On `AiServiceChanged`: the AI service the conversation runs on, which the user may stay on. */
    conversationAiServiceId?: string | null;
    /** Once streaming, the server may have run tools and kept their results: the last message is no longer the user's. */
    afterStart: boolean;
}

const WORDS: Record<AssistantErrorCode, { message: string; remedy: ErrorRemedy }> = {
    AssistantBusy: { message: 'The assistant is already working on a request. Wait for it to finish, then try again.', remedy: 'retry' },
    AiServiceRequired: { message: 'Add your AI service to start. The assistant uses your own key; Stream Vessel adds none.', remedy: 'ai-services' },
    SecretKeyUnreadable: { message: 'The key stored for your AI service can no longer be read. Enter it again.', remedy: 'ai-services' },
    AiServiceRejectedKey: { message: 'Your AI service refused the key. Check it in AI services.', remedy: 'ai-services' },
    AiServiceRateLimited: { message: 'Your AI service is limiting requests. Wait a moment and try again.', remedy: 'retry' },
    AiServiceUnavailable: { message: 'Your AI service did not answer. Try again later.', remedy: 'retry' },
    AiServiceRefused: { message: 'Your AI service refused the request.', remedy: 'retry' },
    ContextTooLong: { message: 'This conversation no longer fits the model. Start a new one.', remedy: 'new-conversation' },
    ToolsUnsupported: { message: 'This model cannot use tools, which the assistant needs. Choose another model in AI services.', remedy: 'ai-services' },
    ModelListUnavailable: { message: 'This AI service does not list its models.', remedy: 'none' },
    ThreadExpired: { message: 'This conversation has ended on the server: it was idle for an hour, or the service restarted. Start a new one.', remedy: 'new-conversation' },
    AssistantSuperseded: { message: 'This conversation continued in another tab.', remedy: 'new-conversation' },
    RunNotActive: { message: 'The assistant had already answered. Send it again.', remedy: 'none' },
    InvalidQueuedMessage: { message: 'That message could not be added to the answer. Send it once the answer is done.', remedy: 'none' },
    AssistantFailed: { message: 'Something went wrong on our side. Try again.', remedy: 'retry' },
    RunLimitReached: { message: 'The assistant stopped after 50 steps. Let it continue, or narrow the request.', remedy: 'continue' },
    VersioningRequestNotOffered: { message: 'The owner cannot be asked from here.', remedy: 'none' },
    TooManyVersioningRequests: { message: 'The owner has been asked too often today. Try again tomorrow.', remedy: 'none' },
    AiServiceChanged: { message: 'This conversation runs on another AI service. Start a new conversation to use the one chosen.', remedy: 'new-conversation' },
};

/** The server's validation refusals, by the field they name. */
const FIELD_WORDS: Record<string, string> = {
    baseUrl: 'The server does not accept this address. It takes https, and http only to hosts it is set up to trust.',
    apiKey: 'Enter the API key again: it goes with the kind and address.',
};

function isCode(code: unknown): code is AssistantErrorCode {
    return typeof code === 'string' && code in WORDS;
}

/**
 * A stopped run as `@ag-ui/client` reports it: RUN_ERROR `abort` once the stream has started, an
 * AbortError before. The panel also asks the run's own signal, which covers either.
 */
export function isStop(failure: { code?: unknown; name?: string } | null | undefined): boolean {
    return failure?.code === 'abort' || failure?.name === 'AbortError';
}

/** The server's code for a refusal `HttpClient` reported, when it is one the panel words. */
export function errorCodeOf(error: unknown): AssistantErrorCode | null {
    const code = backendErrorCode((error as { error?: unknown })?.error);
    return isCode(code) ? code : null;
}

export function wordsFor(code: AssistantErrorCode): string {
    return WORDS[code].message;
}

export function runErrorFailure(event: {
    code?: string; message?: string; aiService?: AiServiceAnswer | null; conversationAiServiceId?: string | null;
}): AssistantFailure {
    if (event.code === 'AiServiceChanged') {
        // The server's own words name the AI service the chat would move to; the chat names both when it knows them.
        return {
            code: event.code, message: event.message || WORDS[event.code].message, remedy: WORDS[event.code].remedy, aiService: null,
            conversationAiServiceId: event.conversationAiServiceId ?? null, afterStart: true,
        };
    }
    if (isCode(event.code)) {
        return { code: event.code, ...WORDS[event.code], aiService: event.aiService ?? null, afterStart: true };
    }
    return { code: 'Unknown', message: 'The assistant stopped with an error. Try again.', remedy: 'retry', afterStart: true };
}

/**
 * A run that failed before its stream started: `HttpAgent` throws an Error carrying the HTTP
 * `status` and the parsed body as `payload`; a network failure carries neither.
 */
export function runFailure(error: unknown, retryAfterSeconds: number | null = null): AssistantFailure {
    const status = (error as { status?: number })?.status;
    const payload = (error as { payload?: unknown })?.payload as Partial<AssistantErrorBody> | undefined;
    const code = backendErrorCode(payload);
    if (code === 'AssistantBusy' && retryAfterSeconds) {
        const message = `The assistant is busy with other answers. Try again in ${plural(retryAfterSeconds, 'second')}.`;
        return { code, message, remedy: 'retry', aiService: null, afterStart: false };
    }
    if (isCode(code)) {
        return { code, ...WORDS[code], aiService: payload.aiService ?? null, afterStart: false };
    }
    if (status === 404) {
        return { code: 'Off', message: 'The assistant is not available on this server.', remedy: 'none', afterStart: false };
    }
    if (status === 401) {
        return { code: 'Unknown', message: 'Your session has ended. Sign in again.', remedy: 'sign-in', afterStart: false };
    }
    if (!status) {
        return { code: 'Unavailable', message: 'The assistant could not be reached. Check your connection and try again.', remedy: 'retry', afterStart: false };
    }
    return { code: 'Unknown', message: 'The assistant could not answer. Try again.', remedy: 'retry', afterStart: false };
}

/** The settings page is where these are fixed, so it says what to do there rather than where to go. */
const SETTINGS_WORDS: Partial<Record<AssistantErrorCode, string>> = {
    AiServiceRejectedKey: 'Your AI service refused this key. Check it, or get a new one.',
    ToolsUnsupported: 'This model cannot use tools, which the assistant needs.',
};

export function settingsFailure(error: unknown): string {
    const body = (error as { error?: Partial<AssistantErrorBody> })?.error;
    const answer = body?.aiService ? ` The AI service said: ${body.aiService.status} ${body.aiService.message}` : '';
    const code = errorCodeOf(error);
    if (code) {
        return (SETTINGS_WORDS[code] ?? WORDS[code].message) + answer;
    }
    const field = (body as { fieldErrors?: { field?: string }[] })?.fieldErrors?.[0]?.field;
    if (field && FIELD_WORDS[field]) {
        return FIELD_WORDS[field];
    }
    return (body?.message || 'That did not work. Try again.') + answer;
}
