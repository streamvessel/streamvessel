package com.streamvessel.be;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.security.EncryptionKeyCheck;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ApplicationContextInitializer;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.core.io.support.SpringFactoriesLoader;

/** A blank {@code app.password} must stop the server. */
class StartWithoutEncryptionKeyTest {

    @Test
    void serverRefusesBeforeItTouchesTheDatabase() {
        // Nothing listens there, so reaching for the database would fail with another error.
        assertThatThrownBy(() -> SpringApplication.run(
                        StreamVesselApplication.class,
                        "--app.password=",
                        "--spring.datasource.url=jdbc:postgresql://localhost:1/none",
                        "--spring.datasource.driver-class-name=org.postgresql.Driver",
                        "--server.port=0",
                        "--management.server.port=0"))
                .hasStackTraceContaining("Cannot start without an encryption key");
    }

    /** The start above may already be refused by whatever supplies the key, so the check has its own test. */
    @Test
    void checkIsRegisteredAndNamesTheVariable() {
        assertThat(SpringFactoriesLoader.forDefaultResourceLocation().load(ApplicationContextInitializer.class))
                .hasAtLeastOneElementOfType(EncryptionKeyCheck.class);
        try (GenericApplicationContext context = new GenericApplicationContext()) {
            assertThatThrownBy(() -> new EncryptionKeyCheck().initialize(context))
                    .hasMessageContaining("APP_PASSWORD is not set");
        }
    }
}
