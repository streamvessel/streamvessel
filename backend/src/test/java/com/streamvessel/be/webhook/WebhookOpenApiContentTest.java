package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.config.OpenApiSupport;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * What {@code docs/openapi/webhooks.json} must say. It reads the committed file, which
 * {@code OpenApiSpecTest} keeps equal to the generated one.
 */
class WebhookOpenApiContentTest {

    private static JsonNode spec() throws Exception {
        return OpenApiSupport.committedSpec("webhooks");
    }

    @Test
    void refusalsAndThePayloadAreDescribed() throws Exception {
        JsonNode spec = spec();

        assertThat(spec.path("paths")
                        .path("/api/webhooks")
                        .path("post")
                        .path("responses")
                        .has("4XX"))
                .isTrue();
        assertThat(spec.path("components")
                        .path("schemas")
                        .path("CodedErrorResponse")
                        .path("properties")
                        .path("errorCode")
                        .path("enum")
                        .toString())
                .contains("\"AutomationManaged\"");
        assertThat(spec.path("webhooks").path("object.created").path("post").isMissingNode())
                .isFalse();
        assertThat(spec.path("components")
                        .path("schemas")
                        .path("WebhookPayload")
                        .path("properties")
                        .path("type")
                        .path("enum")
                        .toString())
                .contains("\"object.created\"");
    }

    /** The spec must carry the names on the wire, not the Java enum constants. */
    @Test
    void enumsUseTheirWireNames() throws Exception {
        JsonNode schemas = spec().path("components").path("schemas");

        assertThat(schemas.path("AutomationResponse")
                        .path("properties")
                        .path("status")
                        .path("enum")
                        .toString())
                .contains("\"pending_approval\"")
                .doesNotContain("PENDING_APPROVAL");
        assertThat(schemas.path("AutomationResponse")
                        .path("properties")
                        .path("interval")
                        .path("enum")
                        .toString())
                .contains("\"1m\"", "\"1d\"");
    }
}
