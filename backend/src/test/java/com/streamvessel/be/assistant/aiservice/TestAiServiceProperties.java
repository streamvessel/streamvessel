package com.streamvessel.be.assistant.aiservice;

import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

/** The AI service limits as an install gets them with nothing set: the record's own defaults. */
public final class TestAiServiceProperties {

    private TestAiServiceProperties() {}

    public static AiServiceProperties defaults() {
        return new Binder(new MapConfigurationPropertySource())
                .bindOrCreate("app.assistant.ai-service", AiServiceProperties.class);
    }
}
