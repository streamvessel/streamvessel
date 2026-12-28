package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Inbound MVC CORS policy. Exercises {@link AppConfiguration#corsConfigurer}
 * directly against a real {@link CorsRegistry}, so no Spring context is needed.
 */
class CorsConfigurationTest {

    @ParameterizedTest(name = "no extension CORS mapping when extension id is [{0}]")
    @NullAndEmptySource
    @ValueSource(strings = "   ")
    void noExtensionId_registersNothing(String extensionId) {
        // With no concrete origin, registering the mapping would expose the malformed
        // "chrome-extension://" origin with credentials.
        assertThat(corsConfigurations(extensionId)).isEmpty();
    }

    @Test
    void validExtensionId_allowsOnlyTheIntendedOrigin() {
        CorsConfiguration cfg = mapping("my-extension-id");

        // Literal origin, not a pattern — so a stray '*' in the id can't widen the match.
        assertThat(cfg.getAllowedOrigins()).containsExactly("chrome-extension://my-extension-id");
        assertThat(cfg.getAllowedOriginPatterns()).isNullOrEmpty();
    }

    @Test
    void validExtensionId_dropsTraceAndConnect() {
        CorsConfiguration cfg = mapping("my-extension-id");

        assertThat(cfg.getAllowedMethods())
                .contains("GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH")
                .doesNotContain("TRACE", "CONNECT");
    }

    @Test
    void validExtensionId_whitelistsHeadersInsteadOfWildcard() {
        CorsConfiguration cfg = mapping("my-extension-id");

        assertThat(cfg.getAllowedHeaders())
                .containsExactlyInAnyOrder("Content-Type", "X-XSRF-TOKEN")
                .doesNotContain("*");
    }

    @Test
    void validExtensionId_allowsCredentials() {
        // Safe only because it is paired with a single concrete origin, never a wildcard.
        assertThat(mapping("my-extension-id").getAllowCredentials()).isTrue();
    }

    private static CorsConfiguration mapping(String extensionId) {
        Map<String, CorsConfiguration> configs = corsConfigurations(extensionId);
        assertThat(configs).containsKey("/**");
        return configs.get("/**");
    }

    private static Map<String, CorsConfiguration> corsConfigurations(String extensionId) {
        WebMvcConfigurer configurer = new AppConfiguration(extensionId).corsConfigurer();
        var registry = new ExposingCorsRegistry();
        configurer.addCorsMappings(registry);
        return registry.configs();
    }

    /** {@code CorsRegistry#getCorsConfigurations} is protected; a subclass can surface it. */
    private static final class ExposingCorsRegistry extends CorsRegistry {
        Map<String, CorsConfiguration> configs() {
            return getCorsConfigurations();
        }
    }
}
