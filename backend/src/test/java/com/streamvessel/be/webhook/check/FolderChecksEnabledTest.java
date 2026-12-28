package com.streamvessel.be.webhook.check;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.stereotype.Component;

/** The automations switch stops the folder checks, read as the install config reads it. */
class FolderChecksEnabledTest {

    @Component
    @FolderChecksEnabled
    static class Worker {}

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withUserConfiguration(Worker.class)
            .withPropertyValues("app.automations.check.enabled=true");

    @ParameterizedTest
    @ValueSource(strings = {"true", "yes", "on", "1"})
    void runWhileAutomationsAreOn(String on) {
        runner.withPropertyValues("app.automations.enabled=" + on)
                .run(context -> assertThat(context).hasSingleBean(Worker.class));
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "false", "no", "off", "0"})
    void stopWhileAutomationsAreOffOrUnset(String off) {
        var configured = off.isEmpty() ? runner : runner.withPropertyValues("app.automations.enabled=" + off);
        configured.run(context -> assertThat(context).doesNotHaveBean(Worker.class));
    }
}
