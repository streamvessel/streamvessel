package com.streamvessel.be.assistant.aiservice;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Limits on each call to a user's AI service. See docs/design-notes/assistant.md.
 *
 * @param maxTokens     output room for one step on any AI service, thinking included. Thinking
 *                      models (Opus 5.5, Sonnet 5.5) need room to think before they call a tool.
 * @param answerTimeout how long a call waits with no data. The call is not streamed, so this is
 *                      also how long the model has to write its whole answer.
 * @param callDeadline  the whole call, connecting through the last byte, however slowly the answer
 *                      arrives.
 */
@ConfigurationProperties(prefix = "app.assistant.ai-service")
public record AiServiceProperties(
        @DefaultValue("16000") int maxTokens,
        @DefaultValue("3m") Duration answerTimeout,
        @DefaultValue("5m") Duration callDeadline) {

    public AiServiceProperties {
        if (maxTokens < 1) {
            throw new IllegalArgumentException("app.assistant.ai-service.max-tokens must be at least 1");
        }
        if (!answerTimeout.isPositive() || !callDeadline.isPositive()) {
            throw new IllegalArgumentException("app.assistant.ai-service timeouts must be positive");
        }
    }
}
