package com.streamvessel.be.assistant.aiservice;

/** Why a call to the AI service failed, as the API and {@code RUN_ERROR} name it. */
public enum AiServiceErrorCode {
    /** The AI service answered 401 or 403. */
    AiServiceRejectedKey,
    /** It answered 429. */
    AiServiceRateLimited,
    /** It answered 5xx, or nothing. The only code a retry can help. */
    AiServiceUnavailable,
    /** Any other 4xx, or a URL this deployment will not call. */
    AiServiceRefused,
    /** The conversation no longer fits the model. */
    ContextTooLong,
    /** The model, or the AI service, does not take tools. */
    ToolsUnsupported,
    /** The AI service has no list of models, or answered it in a form this cannot read. */
    ModelListUnavailable
}
