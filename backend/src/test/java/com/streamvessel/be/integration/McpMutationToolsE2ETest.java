package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The write and destructive tools over the transport. Every scope test pairs the refusal with a
 * higher-scoped token succeeding on the identical call — a refusal alone would also show if the
 * tool were simply broken. The overwrite and bucket-boundary cases need this tier because only
 * out here can an object's bytes be read back afterwards.
 */
class McpMutationToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-mutation-tools-e2e";
    /** A second bucket the same credentials reach, for cross-bucket copy coverage. */
    private static final String SECOND_BUCKET = "mcp-mutation-tools-e2e-second";

    @BeforeEach
    void seedBuckets() {
        freshBucket(BUCKET);
        freshBucket(SECOND_BUCKET);
    }

    @Test
    void aReadScopedTokenIsRejectedByAWriteToolWhileAWriteScopedTokenSucceedsOnTheSameCall() {
        Long userId = seedUser("mcp-write-scope@example.com");
        UUID connection = seedConnection(userId, "write-scope-owned");
        Map<String, Object> arguments = Map.of(
                "connectionId",
                connection.toString(),
                "bucket",
                BUCKET,
                "key",
                "scope-check.txt",
                "content",
                "hello from mcp");

        String readToken = mint(userId, McpScope.READ);
        try (McpSyncClient client = connect(readToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("write_object")
                    .arguments(arguments)
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("Write files");
        }
        assertThat(objectExists(BUCKET, "scope-check.txt"))
                .as("a rejected call must never reach the storage write")
                .isFalse();

        String writeToken = mint(userId, McpScope.WRITE);
        try (McpSyncClient client = connect(writeToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("write_object")
                    .arguments(arguments)
                    .build());

            assertThat(result.isError())
                    .as("positive control: the identical call shape must succeed with WRITE scope, "
                            + "or the rejection above proves nothing about scope enforcement")
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(objectExists(BUCKET, "scope-check.txt")).isTrue();
    }

    /** Reading the destination back is the assertion: the call answered {@code isError=false}
     *  while the bytes underneath were already gone. */
    @Test
    void copyObjectRefusesToReplaceAnExistingDestinationUntilOverwriteIsPassed() {
        Long userId = seedUser("mcp-copy-overwrite@example.com");
        UUID connection = seedConnection(userId, "copy-overwrite-owned");
        put(BUCKET, "source.txt", "source body");
        put(BUCKET, "destination.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(copy(connection, BUCKET, null));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("overwrite=true");
            assertThat(bodyOf(BUCKET, "destination.txt"))
                    .as("the whole point: the destination's bytes must still be there")
                    .isEqualTo("PRECIOUS ORIGINAL");

            McpSchema.CallToolResult allowed = client.callTool(copy(connection, BUCKET, true));
            assertThat(allowed.isError())
                    .as("positive control: overwrite=true must still be able to replace it, or the "
                            + "refusal above proves nothing about the guard")
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(bodyOf(BUCKET, "destination.txt")).isEqualTo("source body");
    }

    @Test
    void createUploadLinkRefusesAnExistingKeyUntilOverwriteIsPassed() {
        Long userId = seedUser("mcp-upload-link@example.com");
        UUID connection = seedConnection(userId, "upload-link-owned");
        put(BUCKET, "taken.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(uploadLink(connection, BUCKET, "taken.txt", null));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("overwrite=true");

            McpSchema.CallToolResult allowed = client.callTool(uploadLink(connection, BUCKET, "taken.txt", true));
            assertThat(allowed.isError())
                    .as("positive control: overwrite=true must still mint a URL")
                    .isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(allowed)).contains("http");
        }
    }

    /** A dropped {@code contentType} falls back to {@code text/plain} silently, so the stored
     *  object's real Content-Type is what has to be checked. */
    @Test
    void writeObjectStoresTheProvidedContentTypeRatherThanSilentlyDefaulting() {
        Long userId = seedUser("mcp-content-type@example.com");
        UUID connection = seedConnection(userId, "content-type-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("write_object")
                    .arguments(Map.of(
                            "connectionId", connection.toString(),
                            "bucket", BUCKET,
                            "key", "data.json",
                            "content", "{\"a\":1}",
                            "contentType", "application/json"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        }

        assertThat(adminS3().headObject(b -> b.bucket(BUCKET).key("data.json")).contentType())
                .as("a contentType argument dropped by the transport would default to text/plain "
                        + "instead, and nothing but reading the stored object catches that")
                .isEqualTo("application/json");
    }

    /** Both shapes over the wire: an absent {@code overwrite} and an explicit {@code false}. A
     *  Java-argument {@code false} is the one path the schema-drop bug walks straight through. */
    @Test
    void writeObjectRefusesToReplaceAnExistingKeyUntilOverwriteIsPassed() {
        Long userId = seedUser("mcp-write-overwrite@example.com");
        UUID connection = seedConnection(userId, "write-overwrite-owned");
        put(BUCKET, "taken.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            for (Boolean overwrite : new Boolean[] {null, false}) {
                McpSchema.CallToolResult refused =
                        client.callTool(write(connection, "taken.txt", "replacement", overwrite));

                assertThat(refused.isError()).as("overwrite=%s", overwrite).isEqualTo(Boolean.TRUE);
                assertThat(textOf(refused)).contains("overwrite=true");
                assertThat(bodyOf(BUCKET, "taken.txt"))
                        .as("overwrite=%s: the object's bytes must still be there", overwrite)
                        .isEqualTo("PRECIOUS ORIGINAL");
            }

            McpSchema.CallToolResult allowed = client.callTool(write(connection, "taken.txt", "replacement", true));
            assertThat(allowed.isError())
                    .as("positive control: overwrite=true must still be able to replace it, or the "
                            + "refusals above prove nothing about the guard")
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(bodyOf(BUCKET, "taken.txt")).isEqualTo("replacement");
    }

    /** This is the tool that hands out an unauthenticated PUT capability. */
    @Test
    void aReadScopedTokenCannotMintAnUploadLinkWhileAWriteScopedTokenCan() {
        Long userId = seedUser("mcp-upload-link-scope@example.com");
        UUID connection = seedConnection(userId, "upload-link-scope-owned");

        String readToken = mint(userId, McpScope.READ);
        try (McpSyncClient client = connect(readToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(uploadLink(connection, BUCKET, "link-scope.txt", null));

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("Write files");
            assertThat(textOf(result))
                    .as("a refusal must not still carry the signed URL it refused to hand out")
                    .doesNotContain("X-Amz-Signature");
        }

        String writeToken = mint(userId, McpScope.WRITE);
        try (McpSyncClient client = connect(writeToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(uploadLink(connection, BUCKET, "link-scope.txt", null));

            assertThat(result.isError())
                    .as("positive control: the identical call must succeed with WRITE scope")
                    .isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("X-Amz-Signature");
        }
    }

    /**
     * {@code doesObjectExist} 404s the same way for a missing bucket as for a missing key, so
     * without the reachability probe this signs a PUT URL for a bucket that does not exist.
     * Nothing else refuses it: the connection's bucket list is not a boundary.
     */
    @Test
    void createUploadLinkRefusesABucketThatDoesNotExist() {
        Long userId = seedUser("mcp-upload-link-missing@example.com");
        String missing = "mcp-mutation-tools-e2e-missing";
        UUID connection = seedConnection(userId, "missing-bucket-owned");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(uploadLink(connection, missing, "nowhere.txt", true));

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("NoSuchBucket");
            assertThat(textOf(result)).doesNotContain("X-Amz-Signature");
        }
    }

    /** If the live-listing fallback in {@code getConnectionBuckets} stopped firing, every
     *  unrestricted user would lose all three write tools with an otherwise green suite. */
    @Test
    void anUnrestrictedConnectionCanUseAllThreeWriteToolsAgainstARealBucket() {
        Long userId = seedUser("mcp-unrestricted@example.com");
        UUID connection = seedConnection(userId, "unrestricted-owned");
        put(BUCKET, "unrestricted-source.txt", "source body");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult written = client.callTool(McpSchema.CallToolRequest.builder("write_object")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "unrestricted-written.txt",
                            "content",
                            "hello unrestricted"))
                    .build());
            assertThat(written.isError()).isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult copied = client.callTool(McpSchema.CallToolRequest.builder("copy_object")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "sourceBucket",
                            BUCKET,
                            "sourceKey",
                            "unrestricted-source.txt",
                            "destinationBucket",
                            BUCKET,
                            "destinationKey",
                            "unrestricted-copied.txt"))
                    .build());
            assertThat(copied.isError()).isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult linked =
                    client.callTool(uploadLink(connection, BUCKET, "unrestricted-linked.txt", null));
            assertThat(linked.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(linked)).contains("http");
        }

        assertThat(objectExists(BUCKET, "unrestricted-written.txt")).isTrue();
        assertThat(objectExists(BUCKET, "unrestricted-copied.txt")).isTrue();
    }

    /** The only shape that exercises both boundary checks against genuinely different values. */
    @Test
    void copyObjectSucceedsAcrossTwoDifferentBucketsOnTheSameConnection() {
        Long userId = seedUser("mcp-cross-bucket-copy@example.com");
        UUID connection = seedConnection(userId, "cross-bucket-owned");
        put(BUCKET, "source.txt", "source body");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("copy_object")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "sourceBucket",
                            BUCKET,
                            "sourceKey",
                            "source.txt",
                            "destinationBucket",
                            SECOND_BUCKET,
                            "destinationKey",
                            "destination.txt"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        }

        assertThat(objectExists(SECOND_BUCKET, "destination.txt")).isTrue();
    }

    // --- move_object / delete_object / delete_prefix ---------------------------------------

    /** The FULL tier on the wire: {@code delete_object} destroys data rather than merely writing. */
    @Test
    void aWriteScopedTokenCannotDeleteAnObjectWhileAFullScopedTokenCanOnTheSameCall() {
        Long userId = seedUser("mcp-full-scope@example.com");
        UUID connection = seedConnection(userId, "full-scope-owned");
        put(BUCKET, "doomed.txt", "gone soon");
        Map<String, Object> arguments =
                Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "doomed.txt");

        String writeToken = mint(userId, McpScope.WRITE);
        try (McpSyncClient client = connect(writeToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("delete_object")
                    .arguments(arguments)
                    .build());

            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("Replace and delete");
        }
        assertThat(objectExists(BUCKET, "doomed.txt"))
                .as("a rejected call must never reach the storage delete")
                .isTrue();

        String fullToken = mint(userId, McpScope.FULL);
        try (McpSyncClient client = connect(fullToken)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("delete_object")
                    .arguments(arguments)
                    .build());

            assertThat(result.isError())
                    .as("positive control: the identical call shape must succeed with FULL scope")
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(objectExists(BUCKET, "doomed.txt")).isFalse();
    }

    /** The assertion move needs that copy did not: the SOURCE must survive a refused move, which
     *  is what proves the guard ran before the copy-and-delete rather than after it. */
    @Test
    void moveObjectRefusesToReplaceAnExistingDestinationUntilOverwriteIsPassedAndTheSourceSurvivesTheRefusal() {
        Long userId = seedUser("mcp-move-overwrite@example.com");
        UUID connection = seedConnection(userId, "move-overwrite-owned");
        put(BUCKET, "move-source.txt", "source body");
        put(BUCKET, "move-destination.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(move(connection, BUCKET, null));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("overwrite=true");
            assertThat(bodyOf(BUCKET, "move-destination.txt"))
                    .as("the whole point: the destination's bytes must still be there")
                    .isEqualTo("PRECIOUS ORIGINAL");
            assertThat(objectExists(BUCKET, "move-source.txt"))
                    .as("the guard runs before the copy-and-delete, so a refused move must not "
                            + "touch the source either")
                    .isTrue();

            McpSchema.CallToolResult allowed = client.callTool(move(connection, BUCKET, true));
            assertThat(allowed.isError())
                    .as("positive control: overwrite=true must still be able to replace it, or the "
                            + "refusal above proves nothing about the guard")
                    .isNotEqualTo(Boolean.TRUE);
        }
        assertThat(bodyOf(BUCKET, "move-destination.txt")).isEqualTo("source body");
        assertThat(objectExists(BUCKET, "move-source.txt"))
                .as("a successful move must delete the source")
                .isFalse();
    }

    /**
     * A move onto its own source deletes the key it just wrote. MinIO-family backends go through
     * with the self-copy where real AWS refuses it, which is why the guard has to be ours.
     *
     * <p>The refusal text is asserted to name the self-move and <em>not</em> to suggest
     * {@code overwrite=true}, whose only effect here is total loss.
     */
    @Test
    void moveObjectRefusesToMoveAnObjectOntoItselfAndTheObjectSurvivesBothAttempts() {
        Long userId = seedUser("mcp-self-move@example.com");
        UUID connection = seedConnection(userId, "self-move-owned");
        put(BUCKET, "self.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused =
                    client.callTool(move(connection, BUCKET, "self.txt", BUCKET, "self.txt", null));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("onto itself").contains("self.txt");
            assertThat(textOf(refused))
                    .as("the old refusal's advice was the path into the loss — it must not reappear")
                    .doesNotContain("overwrite=true");

            McpSchema.CallToolResult refusedAgain =
                    client.callTool(move(connection, BUCKET, "self.txt", BUCKET, "self.txt", true));
            assertThat(refusedAgain.isError())
                    .as("overwrite=true is what destroyed the object before")
                    .isEqualTo(Boolean.TRUE);
            assertThat(textOf(refusedAgain)).contains("onto itself");

            McpSchema.CallToolResult allowed =
                    client.callTool(move(connection, BUCKET, "self.txt", BUCKET, "moved.txt", null));
            assertThat(allowed.isError())
                    .as("positive control: a move to a different key still works, so the refusals "
                            + "above are the identity check and not a broken tool")
                    .isNotEqualTo(Boolean.TRUE);
        }

        assertThat(objectExists(BUCKET, "moved.txt")).isTrue();
        assertThat(bodyOf(BUCKET, "moved.txt"))
                .as("the object survived both self-move attempts intact")
                .isEqualTo("PRECIOUS ORIGINAL");
    }

    /** A self-copy cannot lose the object the way a self-move does, but what it does instead is
     *  backend-dependent — the one refusal we control is what is pinned here. */
    @Test
    void copyObjectRefusesToCopyAnObjectOntoItselfWhicheverOverwriteIsPassed() {
        Long userId = seedUser("mcp-self-copy@example.com");
        UUID connection = seedConnection(userId, "self-copy-owned");
        put(BUCKET, "self-copy.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            for (Boolean overwrite : new Boolean[] {null, true}) {
                McpSchema.CallToolResult refused =
                        client.callTool(copy(connection, BUCKET, "self-copy.txt", BUCKET, "self-copy.txt", overwrite));

                assertThat(refused.isError()).as("overwrite=%s", overwrite).isEqualTo(Boolean.TRUE);
                assertThat(textOf(refused)).contains("onto itself").contains("self-copy.txt");
            }

            McpSchema.CallToolResult allowed =
                    client.callTool(copy(connection, BUCKET, "self-copy.txt", BUCKET, "self-copied.txt", null));
            assertThat(allowed.isError())
                    .as("positive control: a copy to a different key still works, so the refusals "
                            + "above are the identity check and not a broken tool")
                    .isNotEqualTo(Boolean.TRUE);
        }

        assertThat(bodyOf(BUCKET, "self-copy.txt")).isEqualTo("PRECIOUS ORIGINAL");
        assertThat(bodyOf(BUCKET, "self-copied.txt")).isEqualTo("PRECIOUS ORIGINAL");
    }

    /**
     * The point of requiring the slash: the delete that does run leaves the sibling key a
     * slash-less prefix would also have matched.
     *
     * <p>The refusal text is asserted for the prefix itself, not just {@code contains("/")} — it
     * once shipped with an unsubstituted {@code %s}, which the weaker assertion satisfied.
     */
    @Test
    void deletePrefixRequiresATrailingSlashAndThenDeletesEverythingUnderTheFolderOnly() {
        Long userId = seedUser("mcp-delete-prefix@example.com");
        UUID connection = seedConnection(userId, "delete-prefix-owned");
        put(BUCKET, "purge/a.txt", "a");
        put(BUCKET, "purge/sub/b.txt", "b");
        put(BUCKET, "purge-archive/c.txt", "c");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult rejected = client.callTool(McpSchema.CallToolRequest.builder("delete_prefix")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "keyPrefix", "purge"))
                    .build());
            assertThat(rejected.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(rejected))
                    .contains("'purge' must end in '/'")
                    .contains("'purge-archive/...'")
                    .doesNotContain("%s");

            McpSchema.CallToolResult deleted = client.callTool(McpSchema.CallToolRequest.builder("delete_prefix")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "keyPrefix", "purge/"))
                    .build());
            assertThat(deleted.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(deleted)).contains("Deleted 2 objects under 'purge/'");
        }

        assertThat(objectExists(BUCKET, "purge/a.txt")).isFalse();
        assertThat(objectExists(BUCKET, "purge/sub/b.txt")).isFalse();
        assertThat(objectExists(BUCKET, "purge-archive/c.txt"))
                .as("the trailing-slash requirement exists precisely to spare this sibling")
                .isTrue();
    }

    /**
     * A list argument over the real transport, and the reason the note is worded as it is: the
     * provider accepts a key that was never there exactly as it accepts a real one.
     */
    @Test
    void deleteObjectsRemovesTheNamedKeysAndSaysNothingAboutOnesThatNeverExisted() {
        Long userId = seedUser("mcp-delete-objects@example.com");
        UUID connection = seedConnection(userId, "delete-objects-owned");
        put(BUCKET, "batch/a.txt", "a");
        put(BUCKET, "batch/b.txt", "b");
        put(BUCKET, "batch/keep.txt", "keep");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("delete_objects")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "keys",
                            List.of("batch/a.txt", "batch/b.txt", "batch/never-was.txt")))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("accepted").contains("not proof");
        }

        assertThat(objectExists(BUCKET, "batch/a.txt")).isFalse();
        assertThat(objectExists(BUCKET, "batch/b.txt")).isFalse();
        assertThat(objectExists(BUCKET, "batch/keep.txt"))
                .as("only the named keys go")
                .isTrue();
    }

    /** The lifetime reported back is the one the URL actually has, which is what makes clamping an
     *  over-long request safe rather than a lie the model relays. */
    @Test
    void createUploadLinkReportsTheLifetimeItGaveRatherThanTheOneAskedFor() {
        Long userId = seedUser("mcp-upload-link-ttl@example.com");
        UUID connection = seedConnection(userId, "upload-link-ttl-owned");
        String token = mint(userId, McpScope.WRITE);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult asked = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "ttl/asked.txt",
                            "expiresInMinutes",
                            45))
                    .build());
            assertThat(asked.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(jsonOf(asked).path("expiresInMinutes").asInt()).isEqualTo(45);

            McpSchema.CallToolResult clamped = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "key",
                            "ttl/clamped.txt",
                            "expiresInMinutes",
                            1440))
                    .build());
            assertThat(clamped.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(jsonOf(clamped).path("expiresInMinutes").asInt()).isEqualTo(60);
        }
    }

    /**
     * A real move against a real backend: the layout below the prefix has to survive, the sources
     * have to be gone, and a sibling prefix must not be dragged along.
     */
    @Test
    void movePrefixCarriesTheFolderAcrossAndLeavesNothingBehind() {
        Long userId = seedUser("mcp-move-prefix@example.com");
        UUID connection = seedConnection(userId, "move-prefix-owned");
        put(BUCKET, "logs/a.txt", "a");
        put(BUCKET, "logs/2026/b.txt", "b");
        put(BUCKET, "logs-archive/c.txt", "c");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(McpSchema.CallToolRequest.builder("move_prefix")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "sourceBucket",
                            BUCKET,
                            "sourcePrefix",
                            "logs/",
                            "destinationBucket",
                            SECOND_BUCKET,
                            "destinationPrefix",
                            "cold/"))
                    .build());

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(result)).contains("Moved 2");
        }

        assertThat(bodyOf(SECOND_BUCKET, "cold/a.txt")).isEqualTo("a");
        assertThat(bodyOf(SECOND_BUCKET, "cold/2026/b.txt"))
                .as("the layout below the prefix is what makes this a folder move")
                .isEqualTo("b");
        assertThat(objectExists(BUCKET, "logs/a.txt")).isFalse();
        assertThat(objectExists(BUCKET, "logs/2026/b.txt")).isFalse();
        assertThat(objectExists(BUCKET, "logs-archive/c.txt"))
                .as("the trailing-slash rule spares the sibling here too")
                .isTrue();
    }

    /** The destination check is one listing, so it has to see an object that is really there. */
    @Test
    void copyPrefixRefusesAnOccupiedDestinationUntilOverwriteIsPassed() {
        Long userId = seedUser("mcp-copy-prefix@example.com");
        UUID connection = seedConnection(userId, "copy-prefix-owned");
        put(BUCKET, "src/a.txt", "a");
        put(BUCKET, "dst/already.txt", "PRECIOUS ORIGINAL");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult refused = client.callTool(copyPrefix(connection, null));
            assertThat(refused.isError()).isEqualTo(Boolean.TRUE);
            // The wording is unit-tested; only this tier can show nothing was written.
            assertThat(objectExists(BUCKET, "dst/a.txt")).isFalse();

            McpSchema.CallToolResult allowed = client.callTool(copyPrefix(connection, true));
            assertThat(allowed.isError())
                    .as("positive control: overwrite=true must still copy, or the refusal proves "
                            + "nothing about the guard")
                    .isNotEqualTo(Boolean.TRUE);
        }

        assertThat(bodyOf(BUCKET, "dst/a.txt")).isEqualTo("a");
        assertThat(bodyOf(BUCKET, "src/a.txt"))
                .as("a copy leaves its source alone")
                .isEqualTo("a");
        assertThat(bodyOf(BUCKET, "dst/already.txt"))
                .as("overwrite lets it write into the folder, not wipe what was there")
                .isEqualTo("PRECIOUS ORIGINAL");
    }

    private static McpSchema.CallToolRequest copyPrefix(UUID connection, Boolean overwrite) {
        Map<String, Object> arguments = new HashMap<>(Map.of(
                "connectionId",
                connection.toString(),
                "sourceBucket",
                BUCKET,
                "sourcePrefix",
                "src/",
                "destinationBucket",
                BUCKET,
                "destinationPrefix",
                "dst/"));
        if (overwrite != null) {
            arguments.put("overwrite", overwrite);
        }
        return McpSchema.CallToolRequest.builder("copy_prefix")
                .arguments(arguments)
                .build();
    }

    /** The WRITE trio's unrestricted-connection test, one tier up. */
    @Test
    void anUnrestrictedConnectionCanUseAllThreeDestructiveToolsAgainstARealBucket() {
        Long userId = seedUser("mcp-unrestricted-destructive@example.com");
        UUID connection = seedConnection(userId, "unrestricted-destructive-owned");
        put(BUCKET, "unrestricted-move-source.txt", "source body");
        put(BUCKET, "unrestricted-doomed.txt", "gone soon");
        put(BUCKET, "unrestricted-purge/a.txt", "a");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult moved = client.callTool(
                    move(connection, BUCKET, "unrestricted-move-source.txt", BUCKET, "unrestricted-moved.txt", null));
            assertThat(moved.isError()).isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult deleted = client.callTool(McpSchema.CallToolRequest.builder("delete_object")
                    .arguments(Map.of(
                            "connectionId", connection.toString(), "bucket", BUCKET, "key", "unrestricted-doomed.txt"))
                    .build());
            assertThat(deleted.isError()).isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult purged = client.callTool(McpSchema.CallToolRequest.builder("delete_prefix")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "bucket",
                            BUCKET,
                            "keyPrefix",
                            "unrestricted-purge/"))
                    .build());
            assertThat(purged.isError()).isNotEqualTo(Boolean.TRUE);
        }

        assertThat(objectExists(BUCKET, "unrestricted-moved.txt")).isTrue();
        assertThat(objectExists(BUCKET, "unrestricted-move-source.txt")).isFalse();
        assertThat(objectExists(BUCKET, "unrestricted-doomed.txt")).isFalse();
        assertThat(objectExists(BUCKET, "unrestricted-purge/a.txt")).isFalse();
    }

    /** The cross-bucket copy's twin — a move also has to delete out of the source bucket. */
    @Test
    void moveObjectSucceedsAcrossTwoDifferentBucketsOnTheSameConnection() {
        Long userId = seedUser("mcp-cross-bucket-move@example.com");
        UUID connection = seedConnection(userId, "cross-bucket-move-owned");
        put(BUCKET, "move-source.txt", "source body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = client.callTool(
                    move(connection, BUCKET, "move-source.txt", SECOND_BUCKET, "move-destination.txt", null));

            assertThat(result.isError()).isNotEqualTo(Boolean.TRUE);
        }

        assertThat(bodyOf(SECOND_BUCKET, "move-destination.txt")).isEqualTo("source body");
        assertThat(objectExists(BUCKET, "move-source.txt"))
                .as("the source deletion targets the SOURCE bucket, not the destination")
                .isFalse();
    }

    private static McpSchema.CallToolRequest move(UUID connection, String destinationBucket, Boolean overwrite) {
        return move(connection, BUCKET, "move-source.txt", destinationBucket, "move-destination.txt", overwrite);
    }

    private static McpSchema.CallToolRequest move(
            UUID connection,
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            Boolean overwrite) {
        Map<String, Object> arguments = new HashMap<>(Map.of(
                "connectionId", connection.toString(),
                "sourceBucket", sourceBucket,
                "sourceKey", sourceKey,
                "destinationBucket", destinationBucket,
                "destinationKey", destinationKey));
        if (overwrite != null) {
            arguments.put("overwrite", overwrite);
        }
        return McpSchema.CallToolRequest.builder("move_object")
                .arguments(arguments)
                .build();
    }

    private static McpSchema.CallToolRequest copy(UUID connection, String destinationBucket, Boolean overwrite) {
        return copy(connection, BUCKET, "source.txt", destinationBucket, "destination.txt", overwrite);
    }

    private static McpSchema.CallToolRequest copy(
            UUID connection,
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            Boolean overwrite) {
        Map<String, Object> arguments = new HashMap<>(Map.of(
                "connectionId", connection.toString(),
                "sourceBucket", sourceBucket,
                "sourceKey", sourceKey,
                "destinationBucket", destinationBucket,
                "destinationKey", destinationKey));
        if (overwrite != null) {
            arguments.put("overwrite", overwrite);
        }
        return McpSchema.CallToolRequest.builder("copy_object")
                .arguments(arguments)
                .build();
    }

    private static McpSchema.CallToolRequest write(UUID connection, String key, String content, Boolean overwrite) {
        Map<String, Object> arguments = new HashMap<>(
                Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", key, "content", content));
        if (overwrite != null) {
            arguments.put("overwrite", overwrite);
        }
        return McpSchema.CallToolRequest.builder("write_object")
                .arguments(arguments)
                .build();
    }

    private static McpSchema.CallToolRequest uploadLink(UUID connection, String bucket, String key, Boolean overwrite) {
        Map<String, Object> arguments =
                new HashMap<>(Map.of("connectionId", connection.toString(), "bucket", bucket, "key", key));
        if (overwrite != null) {
            arguments.put("overwrite", overwrite);
        }
        return McpSchema.CallToolRequest.builder("create_upload_link")
                .arguments(arguments)
                .build();
    }
}
