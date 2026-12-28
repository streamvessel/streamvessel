package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import io.restassured.http.ContentType;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * {@code measure_bucket} over the real MCP transport. {@code S3ServiceBucketSizeChunkTest} covers
 * the chunking and restart mechanics against a mocked gateway; this tier covers what only a real
 * server can show — routing, the tool schema, and that the tool is share-aware rather than
 * owner-only, matching {@code BucketSizeE2ETest} for the REST endpoint.
 */
class McpSizeE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-size-e2e-bucket";

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void theOwnerCountsEveryObjectUnderTheGivenPrefix() {
        put(BUCKET, "projects/alpha/clip.mp4", "alpha");
        put(BUCKET, "projects/alpha-secret/leak.mp4", "secret");
        Long userId = seedUser("mcp-size@example.com");
        UUID connection = seedConnection(userId, "size-owned");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode result = jsonOf(call(client, connection, BUCKET, ""));

            assertThat(result.path("bucket").asString()).isEqualTo(BUCKET);
            assertThat(result.path("objects").asInt()).isEqualTo(2);
            assertThat(result.path("bytes").asLong()).isEqualTo("alpha".length() + "secret".length());
            assertThat(result.path("nextToken").isNull()).isTrue();
            assertThat(result.path("restarted").asBoolean()).isFalse();
            assertThat(result.path("note").asString()).isNotBlank();
        }
    }

    /**
     * Share-aware, unlike {@code check_bucket_exposure}: a token scoped to one prefix still counts,
     * and its total is confined to that prefix — the owner's count above includes the sibling
     * {@code projects/alpha-secret/} object, this one must not.
     */
    @Test
    void aTokenScopedToOnePrefix_isMeasurableConfinedToItsGrant() {
        put(BUCKET, "projects/alpha/clip.mp4", "alpha");
        put(BUCKET, "projects/alpha-secret/leak.mp4", "secret");
        Long userId = seedUser("mcp-size-scoped@example.com");
        UUID connection = seedConnection(userId, "size-scoped");
        String token = mintScoped(
                userId, McpScope.READ.filePermissions(), McpTestAccess.scope(connection, BUCKET, "projects/alpha"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            JsonNode result = jsonOf(call(client, connection, BUCKET, "projects/alpha"));

            assertThat(result.path("objects").asInt()).isEqualTo(1);
            assertThat(result.path("bytes").asLong()).isEqualTo("alpha".length());
        }
    }

    /** The grant, not the caller's say-so, decides what is measurable — a prefix outside it is
     *  refused exactly like any other operation outside a token's own scope. A sibling prefix
     *  ({@code projects/alpha-secret}), not merely one that shares no characters at all, so a
     *  naive string-prefix check on {@code projects/alpha} would wrongly let it through. */
    @Test
    void aPrefixOutsideTheGrant_isRefused() {
        put(BUCKET, "projects/alpha/clip.mp4", "alpha");
        put(BUCKET, "projects/alpha-secret/leak.mp4", "secret");
        Long userId = seedUser("mcp-size-out-of-scope@example.com");
        UUID connection = seedConnection(userId, "size-out-of-scope");
        String token = mintScoped(
                userId, McpScope.READ.filePermissions(), McpTestAccess.scope(connection, BUCKET, "projects/alpha"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult result = call(client, connection, BUCKET, "projects/alpha-secret");

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("outside the part of the storage this connection reaches");
        }
    }

    /**
     * Unlike {@code check_bucket_exposure}, a connection merely shared with the caller — through a
     * real {@code ConnectionShareService} share, not a token scope row — is reachable here. That is
     * the whole point of modelling this on {@code list_multipart_uploads} rather than on the
     * exposure tool: the recipient's own token names no scope at all, and the confinement to
     * {@code team/} comes entirely from the share itself, exactly as {@code
     * BucketSizeE2ETest#aConnectionSharedWithTheCaller_isMeasurableScopedToTheirGrant} shows for the
     * REST endpoint.
     */
    @Test
    void aConnectionSharedWithTheCaller_isMeasurableScopedToTheirGrant() {
        put(BUCKET, "team/report.csv", "numbers");
        put(BUCKET, "outside/report.csv", "not shared");
        String ownerEmail = "mcp-size-share-owner@example.com";
        String recipientEmail = "mcp-size-share-recipient@example.com";
        Long ownerId = seedUser(ownerEmail);
        UUID connection = seedConnection(ownerId, "size-share-owned");
        Session ownerSession = login(ownerEmail);
        Long recipientId = seedUser(recipientEmail);
        Session recipientSession = login(recipientEmail);
        shareScope(ownerSession, connection, recipientEmail, BUCKET, "team/", "READ");
        accept(recipientSession, connection);
        String recipientToken = mint(recipientId, McpScope.READ);

        try (McpSyncClient client = connect(recipientToken)) {
            client.initialize();

            JsonNode result = jsonOf(call(client, connection, BUCKET, "team/"));

            assertThat(result.path("objects").asInt()).isEqualTo(1);
            assertThat(result.path("bytes").asLong()).isEqualTo("numbers".length());
        }
    }

    /** A read tool: the lowest scope tier is enough, unlike a write or delete tool. */
    @Test
    void aReadScopedTokenReachesIt() {
        Long userId = seedUser("mcp-size-read@example.com");
        UUID connection = seedConnection(userId, "size-read-scoped");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult result = call(client, connection, BUCKET, "");

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        }
    }

    private static McpSchema.CallToolResult call(
            McpSyncClient client, UUID connectionId, String bucket, String prefix) {
        return client.callTool(McpSchema.CallToolRequest.builder("measure_bucket")
                .arguments(Map.of("connectionId", connectionId.toString(), "bucket", bucket, "prefix", prefix))
                .build());
    }

    private void shareScope(
            Session ownerSession,
            UUID connectionId,
            String recipientEmail,
            String bucket,
            String keyPrefix,
            String permission) {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"%s","permission":"%s"}
                      """.formatted(connectionId, recipientEmail, bucket, keyPrefix, permission))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
    }

    private void accept(Session recipientSession, UUID connectionId) {
        as(recipientSession)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
    }
}
