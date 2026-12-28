package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.mock.env.MockEnvironment;

/**
 * Every default lives in the record, not in a properties file: src/test/resources's file replaces
 * the main one rather than merging, so a properties-file default would silently vanish under test.
 */
class ConnectionReportPropertiesTest {

    private ConnectionReportProperties bind(ConfigurableEnvironment environment) {
        // bindOrCreate, not bind().orElseThrow(): with no app.support.* present the bind result is
        // unbound. @EnableConfigurationProperties uses create-on-absent semantics too, which is how
        // McpProperties already works with no app.mcp.* in any file.
        return Binder.get(environment).bindOrCreate("app.support", ConnectionReportProperties.class);
    }

    @Test
    void bindsDocumentedDefaultsWhenNothingIsConfigured() {
        ConnectionReportProperties properties = bind(new MockEnvironment());

        assertThat(properties.inbox()).isEmpty();
        assertThat(properties.hasInbox()).isFalse();
        assertThat(properties.report().enabled()).isFalse();
        assertThat(properties.report().maxBytes()).isEqualTo(262144);
        assertThat(properties.report().maxConcurrent()).isEqualTo(16);
        assertThat(properties.report().maxPerIpPerHour()).isEqualTo(5);
        assertThat(properties.report().maxPerHour()).isEqualTo(200);
        assertThat(properties.report().maxEmailsPerHour()).isEqualTo(20);
    }

    @Test
    void overridesBindOverTheDefaults() {
        MockEnvironment environment = new MockEnvironment()
                .withProperty("app.support.inbox", "ops@example.com")
                .withProperty("app.support.report.max-emails-per-hour", "3")
                .withProperty("app.support.report.enabled", "true");

        ConnectionReportProperties properties = bind(environment);

        assertThat(properties.inbox()).isEqualTo("ops@example.com");
        assertThat(properties.report().maxEmailsPerHour()).isEqualTo(3);
        assertThat(properties.report().enabled()).isTrue();
        assertThat(properties.report().maxPerHour()).isEqualTo(200); // untouched
    }
}
