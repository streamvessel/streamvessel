package com.streamvessel.be.assistant.aiservice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.BindException;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

class AiServicePropertiesTest {

    @Test
    void withNothingSetEveryServiceGetsRoomToThink() {
        AiServiceProperties limits = TestAiServiceProperties.defaults();

        assertThat(limits.maxTokens()).isEqualTo(16_000);
        assertThat(limits.answerTimeout()).isEqualTo(Duration.ofMinutes(3));
        assertThat(limits.callDeadline()).isEqualTo(Duration.ofMinutes(5));
    }

    @Test
    void anInstallCanSetEachLimit() {
        AiServiceProperties limits = bind(Map.of(
                "app.assistant.ai-service.max-tokens", "32000",
                "app.assistant.ai-service.answer-timeout", "4m",
                "app.assistant.ai-service.call-deadline", "10m"));

        assertThat(limits.maxTokens()).isEqualTo(32_000);
        assertThat(limits.answerTimeout()).isEqualTo(Duration.ofMinutes(4));
        assertThat(limits.callDeadline()).isEqualTo(Duration.ofMinutes(10));
    }

    @Test
    void aZeroLimitIsRefusedAtStartup() {
        assertThatThrownBy(() -> bind(Map.of("app.assistant.ai-service.max-tokens", "0")))
                .isInstanceOf(BindException.class);
        assertThatThrownBy(() -> bind(Map.of("app.assistant.ai-service.answer-timeout", "0s")))
                .isInstanceOf(BindException.class);
    }

    private static AiServiceProperties bind(Map<String, String> settings) {
        return new Binder(new MapConfigurationPropertySource(settings))
                .bindOrCreate("app.assistant.ai-service", AiServiceProperties.class);
    }
}
