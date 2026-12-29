package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.config.OpenApiSupport;
import java.util.Set;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * What {@code docs/openapi/objects.json} must say. It reads the committed file, which
 * {@code OpenApiSpecTest} keeps equal to the generated one.
 */
class ObjectsOpenApiContentTest {

    private static JsonNode spec() throws Exception {
        return OpenApiSupport.committedSpec("objects");
    }

    @Test
    void modeIsTheListModeEnum() throws Exception {
        JsonNode spec = spec();

        assertThat(spec.at("/components/schemas/ListMode/enum").toString())
                .isEqualTo("[\"children\",\"folders\",\"all\"]");
        JsonNode mode = spec.at("/paths/~1api~1s3~1list~1page/get/parameters")
                .valueStream()
                .filter(parameter -> "mode".equals(parameter.path("name").asString()))
                .findFirst()
                .orElseThrow();
        assertThat(mode.at("/schema/$ref").asString()).isEqualTo("#/components/schemas/ListMode");
    }

    @Test
    void thePagedListingIsTheOnlyOne() throws Exception {
        assertThat(spec().path("paths").propertyNames())
                .contains("/api/s3/list/page")
                .doesNotContain("/api/s3", "/api/s3/list");
    }

    @Test
    void theGroupLeavesTheOtherS3GroupsOut() throws Exception {
        assertThat(spec().path("paths").propertyNames())
                .noneMatch(path -> path.startsWith("/api/s3/connections")
                        || path.startsWith("/api/s3/shares")
                        || path.startsWith("/api/s3/transfers"));
    }

    @Test
    void onlyTheSaveAnswersThatTheFileIsTooLarge() throws Exception {
        assertThat(spec().path("paths")
                        .valueStream()
                        .flatMap(JsonNode::valueStream)
                        .filter(operation -> operation.path("responses").has("413"))
                        .map(operation -> operation.path("operationId").asString()))
                .containsExactly("saveObject");
    }

    /** Only the two owner-only Maintenance reads never reach the storage gateway. */
    @Test
    void everyStorageRouteDescribesTheProviderAnswers() throws Exception {
        JsonNode spec = spec();

        spec.path("paths")
                .forEach(path -> path.forEach(operation -> {
                    // The activity is read from the database alone; it makes no storage call.
                    if (!Set.of("readBucketMetrics", "checkBucketExposure", "connectionActivity")
                            .contains(operation.path("operationId").asString())) {
                        assertThat(operation.path("responses").propertyNames())
                                .as(operation.path("operationId").asString())
                                .contains("403", "404", "422", "429", "502");
                    }
                }));
        assertThat(spec.at("/components/responses/NoAnswer/content/application~1json/examples")
                        .propertyNames())
                .contains("UnknownHost", "StorageTlsFailed", "StorageUnreachable");
        assertThat(spec.at("/components/responses/SecretKeyUnreadable/content/application~1json/schema/$ref")
                        .asString())
                .isEqualTo("#/components/schemas/CodedErrorResponse");
        assertThat(spec.at("/components/schemas/ErrorResponse/properties/provider/oneOf/0/$ref")
                        .asString())
                .isEqualTo("#/components/schemas/ProviderErrorDto");
    }
}
