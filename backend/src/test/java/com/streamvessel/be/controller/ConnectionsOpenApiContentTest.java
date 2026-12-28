package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.config.OpenApiSupport;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * What {@code docs/openapi/connections.json} must say. It reads the committed file, which
 * {@code OpenApiSpecTest} keeps equal to the generated one.
 */
class ConnectionsOpenApiContentTest {

    private static JsonNode spec() throws Exception {
        return OpenApiSupport.committedSpec("connections");
    }

    /** The shapes AGENTS.md pins for the three writes. */
    @Test
    void writesAnswerTheirOwnShapes() throws Exception {
        JsonNode paths = spec().path("paths");
        JsonNode connection = paths.path("/api/s3/connections/{connectionId}");

        assertThat(okSchema(paths.path("/api/s3/connections").path("post"))
                        .path("oneOf")
                        .toString())
                .contains("CreatedConnectionDto", "TestConnectionResultDto");
        assertOutcomeArray(okSchema(connection.path("put")));
        JsonNode setCors =
                okSchema(paths.path("/api/s3/connections/{connectionId}/cors").path("post"));
        assertOutcomeArray(setCors.path("oneOf").path(0));
        assertThat(setCors.path("oneOf").path(1).path("$ref").asString()).isEqualTo("#/components/schemas/CorsOutcome");
        assertThat(okSchema(paths.path("/api/s3/connections/{connectionId}/cors")
                                .path("get"))
                        .path("$ref")
                        .asString())
                .isEqualTo("#/components/schemas/CorsOutcome");
    }

    /** One POST path serves both forms, so the bucket that picks the one-bucket form must stay optional. */
    @Test
    void theBucketToConfigureIsOptional() throws Exception {
        JsonNode bucket = spec().path("paths")
                .path("/api/s3/connections/{connectionId}/cors")
                .path("post")
                .path("parameters")
                .valueStream()
                .filter(parameter -> parameter.path("name").asString().equals("bucket"))
                .findFirst()
                .orElseThrow();

        assertThat(bucket.path("required").asBoolean()).isFalse();
    }

    /** A body matching both branches of the create's oneOf would match neither. */
    @Test
    void theCreateBodiesAreExclusive() throws Exception {
        JsonNode schemas = spec().path("components").path("schemas");
        JsonNode created = schemas.path("CreatedConnectionDto");
        JsonNode tested = schemas.path("TestConnectionResultDto");

        assertThat(requiredOutside(created, tested)).isNotEmpty();
        assertThat(requiredOutside(tested, created)).isNotEmpty();
    }

    /** What {@code schema} requires that {@code other} has no property for. */
    private static List<String> requiredOutside(JsonNode schema, JsonNode other) {
        return schema.path("required")
                .valueStream()
                .map(JsonNode::asString)
                .filter(name -> !other.path("properties").has(name))
                .toList();
    }

    /** Every call that reaches storage can be refused by it, and can find it unreachable. */
    @Test
    void storageCallsDescribeTheirRefusals() throws Exception {
        JsonNode paths = spec().path("paths");
        List<JsonNode> storageCalls = List.of(
                paths.path("/api/s3/connections").path("post"),
                paths.path("/api/s3/connections/{connectionId}").path("put"),
                paths.path("/api/s3/connections/{connectionId}/buckets").path("get"),
                paths.path("/api/s3/connections/{connectionId}/buckets").path("post"),
                paths.path("/api/s3/connections/{connectionId}/cors").path("post"),
                paths.path("/api/s3/connections/{connectionId}/cors").path("get"));

        assertThat(storageCalls)
                .allSatisfy(call -> assertThat(call.path("responses").has("4XX")
                                && call.path("responses").has("502"))
                        .isTrue());
    }

    /** The customizer adds schemas springdoc did not emit; it must not replace the ones it did. */
    @Test
    void springdocSchemasAreKept() throws Exception {
        JsonNode schemas = spec().path("components").path("schemas");

        assertThat(List.of("S3ConnectionDto", "CorsOutcome", "SharedScopeDto"))
                .allSatisfy(name -> assertThat(schemas.path(name).path("type").asString())
                        .as(name)
                        .isEqualTo("object"));
    }

    @Test
    void connectorUsesItsWireNames() throws Exception {
        assertThat(spec().path("components")
                        .path("schemas")
                        .path("S3ConnectionDto")
                        .path("properties")
                        .path("connector")
                        .path("enum")
                        .toString())
                .contains("\"s3\"")
                .doesNotContain("\"S3\"");
    }

    private static void assertOutcomeArray(JsonNode schema) {
        assertThat(schema.path("type").asString()).isEqualTo("array");
        assertThat(schema.path("items").path("$ref").asString()).isEqualTo("#/components/schemas/CorsOutcome");
    }

    private static JsonNode okSchema(JsonNode operation) {
        return operation
                .path("responses")
                .path("200")
                .path("content")
                .path("application/json")
                .path("schema");
    }
}
