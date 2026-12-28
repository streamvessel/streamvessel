package com.streamvessel.be.assistant.aiservice;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.assistant.run.AssistantRunner;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;

/** With the assistant on, the app starts and the AI service limits come from application properties. */
@SpringBootTest(
        classes = StreamVesselApplication.class,
        properties = {"app.assistant.enabled=true", "app.assistant.ai-service.max-tokens=32000"})
class AiServicePropertiesContextTest {

    @Autowired
    private ApplicationContext context;

    @Test
    void theAssistantStartsWithTheConfiguredLimits() {
        assertThat(context.getBean(AiServiceProperties.class).maxTokens()).isEqualTo(32_000);
        assertThat(context.getBeanNamesForType(AiServiceHttp.class)).hasSize(1);
        assertThat(context.getBeanNamesForType(AssistantRunner.class)).hasSize(1);
    }
}
