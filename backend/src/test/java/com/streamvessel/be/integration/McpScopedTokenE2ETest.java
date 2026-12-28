package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * A token restricted to part of what its owner can reach. The negative cases lead: a scoped
 * token that can see something it should not is a silent failure, where a refusal is a loud one.
 */
class McpScopedTokenE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-scoped-token-e2e";
    private static final String OTHER_BUCKET = "mcp-scoped-token-e2e-other";

    @BeforeEach
    void seedBuckets() {
        freshBucket(BUCKET);
        freshBucket(OTHER_BUCKET);
    }

    /** A token scoped to one connection must not be able to tell the other one exists. */
    @Test
    void aScopedTokenSeesOnlyTheConnectionItNames() {
        Long userId = seedUser("mcp-scoped-listing@example.com");
        UUID scoped = seedConnection(userId, "scoped-visible");
        UUID hidden = seedConnection(userId, "scoped-hidden");
        String token = mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(scoped, "", ""));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String listed = textOf(client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build()));

            assertThat(listed).contains(scoped.toString());
            assertThat(listed)
                    .as("a connection the token was not given must not appear")
                    .doesNotContain(hidden.toString())
                    .doesNotContain("scoped-hidden");
        }
    }

    /** And naming it directly must read exactly like naming one that does not exist. */
    @Test
    void aConnectionOutsideTheTokensScopeIsNotFound() {
        Long userId = seedUser("mcp-scoped-direct@example.com");
        UUID scoped = seedConnection(userId, "scoped-direct");
        UUID hidden = seedConnection(userId, "scoped-direct-hidden");
        put(OTHER_BUCKET, "secret.txt", "not for this token");
        String token = mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(scoped, "", ""));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult read = client.callTool(McpSchema.CallToolRequest.builder("read_object")
                    .arguments(Map.of("connectionId", hidden.toString(), "bucket", OTHER_BUCKET, "key", "secret.txt"))
                    .build());

            assertThat(read.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(read)).contains("not found").doesNotContain("not for this token");
        }
    }

    /** The prefix is a boundary on reads, not only on the listing that advertises it. */
    @Test
    void aPrefixScopedTokenCannotReadOutsideItsPrefix() {
        Long userId = seedUser("mcp-scoped-prefix@example.com");
        UUID connection = seedConnection(userId, "scoped-prefix");
        put(BUCKET, "logs/app.log", "inside the scope");
        put(BUCKET, "payroll/salaries.csv", "outside the scope");
        String token =
                mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, "logs/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult inside = client.callTool(McpSchema.CallToolRequest.builder("read_object")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "logs/app.log"))
                    .build());
            assertThat(inside.isError()).as("%s", inside).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(inside)).contains("inside the scope");

            McpSchema.CallToolResult outside = client.callTool(McpSchema.CallToolRequest.builder("read_object")
                    .arguments(Map.of(
                            "connectionId", connection.toString(), "bucket", BUCKET, "key", "payroll/salaries.csv"))
                    .build());
            assertThat(outside.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(outside))
                    .as("the refusal must name the boundary, or the model retries against it")
                    .contains("list_connections")
                    .doesNotContain("outside the scope");
        }
    }

    /**
     * The destination of a copy is the easy one to miss: the source is inside the scope, so a
     * check that only looked at what it was reading would sign this off.
     */
    @Test
    void aPrefixScopedTokenCannotCopyOutOfItsPrefix() {
        Long userId = seedUser("mcp-scoped-copy@example.com");
        UUID connection = seedConnection(userId, "scoped-copy");
        put(BUCKET, "logs/app.log", "inside the scope");
        String token =
                mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, "logs/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult copied = client.callTool(McpSchema.CallToolRequest.builder("copy_object")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "sourceBucket",
                            BUCKET,
                            "sourceKey",
                            "logs/app.log",
                            "destinationBucket",
                            BUCKET,
                            "destinationKey",
                            "exfiltrated/app.log"))
                    .build());

            assertThat(copied.isError()).isEqualTo(Boolean.TRUE);
        }
        assertThat(objectExists(BUCKET, "exfiltrated/app.log"))
                .as("the refusal must have written nothing")
                .isFalse();
    }

    @Test
    void aPrefixScopedTokenCannotDeleteOutsideItsPrefix() {
        Long userId = seedUser("mcp-scoped-delete@example.com");
        UUID connection = seedConnection(userId, "scoped-delete");
        put(BUCKET, "payroll/salaries.csv", "outside the scope");
        String token =
                mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, "logs/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult deleted = client.callTool(McpSchema.CallToolRequest.builder("delete_object")
                    .arguments(Map.of(
                            "connectionId", connection.toString(), "bucket", BUCKET, "key", "payroll/salaries.csv"))
                    .build());

            assertThat(deleted.isError()).isEqualTo(Boolean.TRUE);
        }
        assertThat(objectExists(BUCKET, "payroll/salaries.csv")).isTrue();
    }

    /** The listing reports what this token reaches, not what the connection does. */
    @Test
    void theListingReportsTheTokensOwnScopeAsTheBucketPath() {
        Long userId = seedUser("mcp-scoped-bucketpath@example.com");
        UUID connection = seedConnection(userId, "scoped-bucketpath");
        String token =
                mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, "logs/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String listed = textOf(client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build()));

            assertThat(listed).contains(BUCKET + "/logs/");
        }
    }

    /** An unscoped token is unchanged by any of this — every token minted before scopes existed is one. */
    @Test
    void anUnscopedTokenStillReachesEveryConnectionItsOwnerHas() {
        Long userId = seedUser("mcp-unscoped@example.com");
        UUID first = seedConnection(userId, "unscoped-first");
        UUID second = seedConnection(userId, "unscoped-second");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String listed = textOf(client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build()));

            assertThat(listed).contains(first.toString()).contains(second.toString());
        }
    }

    /**
     * list_buckets answers for the token, not the connection. Otherwise a scoped token enumerates
     * buckets it cannot touch, and list_connections stops being the whole description of what it
     * reaches — which is the property the 404 for an unnamed connection exists to protect.
     */
    @Test
    void aBucketScopedTokenListsOnlyTheBucketItNames() {
        Long userId = seedUser("mcp-scoped-buckets@example.com");
        UUID connection = seedConnection(userId, "scoped-buckets");
        String token = mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, ""));

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String listed = textOf(client.callTool(McpSchema.CallToolRequest.builder("list_buckets")
                    .arguments(Map.of("connectionId", connection.toString()))
                    .build()));

            assertThat(listed).contains(BUCKET).doesNotContain(OTHER_BUCKET);
        }
    }

    /**
     * create_upload_link probes that the bucket exists before signing. Probing the bucket root is
     * refused outright under a prefix scope, which made the tool unusable for exactly the tokens
     * this feature adds — a refusal for a key that is inside the scope.
     */
    @Test
    void aPrefixScopedTokenCanStillMintAnUploadLinkInsideItsPrefix() {
        Long userId = seedUser("mcp-scoped-upload@example.com");
        UUID connection = seedConnection(userId, "scoped-upload");
        String token =
                mintScoped(userId, McpScope.FULL.filePermissions(), McpTestAccess.scope(connection, BUCKET, "logs/"));

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult inside = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "logs/new.txt"))
                    .build());
            assertThat(inside.isError()).as("%s", inside).isNotEqualTo(Boolean.TRUE);
            assertThat(textOf(inside)).contains("X-Amz-Signature");

            McpSchema.CallToolResult outside = client.callTool(McpSchema.CallToolRequest.builder("create_upload_link")
                    .arguments(
                            Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "payroll/new.txt"))
                    .build());
            assertThat(outside.isError()).isEqualTo(Boolean.TRUE);
            assertThat(textOf(outside))
                    .as("a refused link must not leak the capability it refused to grant")
                    .doesNotContain("X-Amz-Signature");
        }
    }

    /** What the listing reports is what both the token and the grant allow; a read-only token must not read as everything. */
    @Test
    void theListingReportsTheTokensPermissionsNotJustTheGrant() {
        Long userId = seedUser("mcp-scoped-tier@example.com");
        seedConnection(userId, "scoped-tier");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            String listed = textOf(client.callTool(
                    McpSchema.CallToolRequest.builder("list_connections").build()));

            assertThat(listed).contains("\"allowed\":[\"LIST\",\"OPEN\"]");
        }
    }
}
