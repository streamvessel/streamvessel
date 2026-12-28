package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.config.OpenApiSupport;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/** What {@code docs/openapi/shares.json} must say. */
class ShareOpenApiContentTest {

    private static JsonNode spec;

    @BeforeAll
    static void readSpec() {
        spec = OpenApiSupport.committedSpec("shares");
    }

    @Test
    void theSignInAndCsrfRefusalsAreStated() {
        assertThat(spec.at("/info/description").asString())
                .contains(
                        "401: DefaultErrorResponse on a session, no body on a client token",
                        "403 DefaultErrorResponse");
    }

    @Test
    void createdAtDoesNotClaimAnOffset() {
        assertThat(spec.at("/components/schemas/ConnectionShareDto/properties/createdAt")
                        .has("format"))
                .isFalse();
    }

    @Test
    void aRefusalIsDescribedInItsOwnShape() {
        assertThat(spec.at("/paths/~1api~1s3~1shares~1{shareId}/delete/responses/404")
                        .toString())
                .contains("#/components/schemas/ShareErrorResponse");
        assertThat(spec.at("/paths/~1api~1s3~1shares/post/responses").has("429"))
                .isTrue();
        assertThat(spec.at("/components/schemas/ShareErrorResponse/properties").has("message"))
                .isTrue();
    }
}
