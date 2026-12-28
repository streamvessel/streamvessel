package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/**
 * A worker's host sets these as environment variables, so their spelling has to be one Spring
 * actually binds. A wrong spelling binds nothing and silently leaves the default in place, which
 * looks exactly like a setting that had no effect.
 */
class TransferPropertiesEnvBindingTest {

    private static TransferProperties bind(Map<String, Object> environmentVariables) {
        StandardEnvironment environment = new StandardEnvironment();
        environment
                .getPropertySources()
                .replace(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        new SystemEnvironmentPropertySource(
                                StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME, environmentVariables));
        return Binder.get(environment)
                .bind("transfer.worker", TransferProperties.class)
                .orElseGet(TransferProperties::new);
    }

    @Test
    @DisplayName("the underscored spelling the doc gives operators binds")
    void underscoresBetweenTheWordsBind() {
        assertThat(bind(Map.of("TRANSFER_WORKER_MAX_CONCURRENT_JOBS", "7")).getMaxConcurrentJobs())
                .isEqualTo(7);
    }

    @Test
    @DisplayName("the dashes-removed spelling binds too")
    void theRunTogetherSpellingBinds() {
        assertThat(bind(Map.of("TRANSFER_WORKER_MAXCONCURRENTJOBS", "7")).getMaxConcurrentJobs())
                .isEqualTo(7);
    }

    @Test
    @DisplayName("part size binds from the underscored spelling the doc gives operators")
    void partSizeBindsFromTheDocumentedSpelling() {
        assertThat(bind(Map.of("TRANSFER_WORKER_PART_SIZE_BYTES", "8388608")).getPartSizeBytes())
                .isEqualTo(8388608L);
    }
}
