package com.streamvessel.be.assistant.aiservice;

import java.time.Duration;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** What both wire formats share when they list models. */
final class ModelListing {

    /** More than any AI service offers today; the rest is not read. */
    static final int MAX_MODELS = 1000;

    /** Anthropic pages its list; a list longer than this many pages is cut there. */
    static final int MAX_PAGES = 10;

    /**
     * A list comes at once or not at all, and the form waits on it: far below a model's answer.
     * Each of Anthropic's pages has its own.
     */
    static final Duration DEADLINE = Duration.ofSeconds(30);

    private ModelListing() {}

    /**
     * The answer's body, or why there is no list. A 404, 405 or 501 means the service has no list of
     * models, which the form answers by letting the user type the model; any other refusal is mapped
     * as a call's would be, so a wrong key still reads as one.
     */
    static JsonNode body(AiServiceHttp.Answer answer, JsonMapper json) {
        int status = answer.status();
        if (status == 404 || status == 405 || status == 501) {
            throw unavailable(
                    status,
                    "The AI service has no list of models here: " + AiServiceErrors.messageOf(answer.body(), json));
        }
        if (status / 100 != 2) {
            throw AiServiceErrors.of(status, answer.body(), json);
        }
        try {
            JsonNode root = json.readTree(answer.body());
            if (root.path("data").isArray()) {
                return root;
            }
        } catch (RuntimeException notJson) {
            // Answered below.
        }
        throw unavailable(status, "The AI service answered its list of models in a form this client does not read.");
    }

    private static AiServiceException unavailable(int status, String message) {
        return new AiServiceException(AiServiceErrorCode.ModelListUnavailable, status, message);
    }
}
